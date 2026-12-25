import { createHash } from "node:crypto";

import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { badRequest, conflict, notFound } from "@/lib/api";
import { askClaude } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { readDevRequest } from "@/utils/dev-request";
import { pointCoverage, type StoredCoverage, type StoredPoint } from "@/utils/doc-coverage";
import { splitDocument } from "@/utils/document-text";
import {
  coverageCheckSchema,
  type AiJobDto,
  type CoverageCheckInput,
  type DocCoverageDto,
  type Platform,
} from "@wetestcase/dto";

import { askForList, batchCases, caseSelect, casesListing, textOf, type CaseRow } from "./ai-impact.service";
import { defineJob, enqueueJob, listJobs } from "./ai-job.service";

/**
 * "Test coverage" of a document: every point it makes that can be tested, and
 * the test cases that check each.
 *
 * Cases drafted from a development request that went into the IA are linked to
 * the IA's items, and an imported case to nothing, so the links cannot say
 * whether a document is tested. Here the AI lists the document's points, then
 * reads every test case in the project against them. It is a report: no case,
 * link or requirement is changed by it.
 */

const KIND = "CHECK_COVERAGE";

/**
 * Documents name code — an animation, a colour token, a file — that no manual
 * case should mention, so it must not count as something left untested.
 */
const VISIBLE_ONLY = `Judge only what a tester sees or gets in the running product. Names from code (animations, CSS classes, design tokens, components, files, functions, database fields) are how it is built, not something to test`;

/** Characters of document per call when listing its points. */
const PART_CHARS = 40_000;
/** Characters of test cases per call when judging whether partial ones add up. */
const TOGETHER_CHARS = 40_000;

export async function startCoverageCheck(
  docId: string,
  user: SessionUser,
  input: CoverageCheckInput,
): Promise<AiJobDto> {
  const options = coverageCheckSchema.parse(input);
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, kind: true, iaManaged: true },
  });
  if (!doc) throw notFound("Document");
  if (doc.iaManaged) throw badRequest("The IA page shows the test cases of each of its items.");
  if (doc.kind === "PRD") throw badRequest("A PRD is product background. Check the FRD or development request instead.");
  const [cases, busy] = await Promise.all([
    prisma.testCase.count({ where: { projectId: doc.projectId } }),
    prisma.aiJob.findFirst({
      where: { docId, kind: KIND, status: { in: ["QUEUED", "RUNNING"] } },
      select: { id: true },
    }),
  ]);
  if (cases === 0) throw badRequest("This project has no test cases yet.");
  if (busy) throw conflict("This document's coverage is already being checked.");
  return enqueueJob({ projectId: doc.projectId, kind: KIND, userId: user.id, docId, input: options });
}

const SYSTEM = `You are a senior QA lead checking whether a product's manual test cases test everything a document asks for.
You are strict and literal: you judge only by what the document and the test cases say, never by what a tester would probably also notice. Calling something tested when it is not is the costliest mistake. You answer with JSON only.`;

function pointsPrompt(options: { title: string; part: string; english: boolean; earlier: string[] }) {
  return `${options.earlier.length ? "A part of the document" : "The document"} "${options.title}":
<document>
${options.part}
</document>
${
  options.earlier.length
    ? `
Points already listed from its earlier parts, not to be repeated:
${options.earlier.map((text) => `- ${text}`).join("\n")}
`
    : ""
}
List every point this makes that a tester can check in the running product: each rule, value, limit, message, state, permission, and what a screen or API shows or does.

Rules:
- One point is one behaviour. Keep together the values of one rule; split behaviours that could pass or fail apart.
- State each point once, even when the document repeats it, as completion conditions often do.
- ${VISIBLE_ONLY}: put the visible effect in the point and leave the name out. "Bars use the fade-pulse animation and the muted colour token" is the point "The bars pulse while loading". Where nothing visible is left, or only that something matches what the code already has, there is no point to list. An API's own paths, fields and codes are visible to whoever tests the API, so they stay.
- Leave out background, goals, what is out of scope and open questions.
- text: the point in one short sentence with its exact visible values, in ${options.english ? "English" : "the document's language"}.
- quote: the document's own words for it, copied exactly from one place, at most 300 characters. Escape its quote marks and line breaks for JSON.
- section: the document's own number or heading it is under; "" when there is none.
An empty list is right when nothing here can be tested.

Answer with JSON only, in exactly this shape:
{"points":[{"section":"","text":"","quote":""}]}`;
}

const pointLines = (points: StoredPoint[]) =>
  points.map((point) => `${point.id}: ${point.text}${point.quote ? `\n    "${point.quote}"` : ""}`).join("\n");

function matchPrompt(title: string, points: StoredPoint[], cases: CaseRow[]) {
  return `What the document "${title}" asks for, by id:
<points>
${pointLines(points)}
</points>

Some of the product's test cases (TC ID | title):
<cases>
${casesListing(cases)}
</cases>

Which of these cases check which points? A case checks a point only when its steps bring the behaviour about and its expected result would fail if the behaviour were wrong. Being about the same screen or feature is not enough. A case whose expected result contradicts the point does not check it.
${VISIBLE_ONLY}: a case that checks the visible effect in its own words checks the point, and a name from code it does not mention is not missing. Exact messages, values and limits a user sees do have to be checked.

For each match:
- point: the id. tcId: exactly as listed.
- covers: "FULL" when this case alone checks everything the point says, "PART" when it checks only some of it.
- missing: for PART, what of the point it leaves unchecked, in a few words; "" for FULL.
A case may match several points, or none. An empty list is a good answer.

Answer with JSON only, in exactly this shape:
{"matches":[{"point":"P1","tcId":"","covers":"FULL","missing":""}]}`;
}

function togetherPrompt(title: string, points: StoredPoint[], cases: CaseRow[], tcIds: Map<string, string>) {
  return `What the document "${title}" asks for, by id. No single test case checks all of any of these points, but several check a part:
<points>
${points
  .map(
    (point) =>
      `${pointLines([point])}\n    checked in part by: ${point.matches.map((match) => tcIds.get(match.testCaseId)).join(", ")}`,
  )
  .join("\n")}
</points>

The test cases:
<cases>
${casesListing(cases)}
</cases>

For every point: do the cases named under it, taken together, check everything it says?
${VISIBLE_ONLY}: such a name is never what is missing.
- full: true or false.
- missing: when false, what none of them checks, in a few words; "" when true.

Answer with JSON only, in exactly this shape:
{"points":[{"point":"P1","full":false,"missing":""}]}`;
}

const text = (max: number) =>
  z
    .union([z.string(), z.number()])
    .nullish()
    .transform((value) => String(value ?? "").trim().slice(0, max));

const pointSchema = z.object({
  section: text(200),
  text: z.string().trim().min(1).transform((value) => value.slice(0, 1000)),
  quote: text(1000),
});
const idSchema = z.string().transform((value) => value.trim().toUpperCase());
const matchSchema = z.object({
  point: idSchema,
  tcId: z.union([z.string(), z.number()]).transform((value) => String(value).trim().toLowerCase()),
  covers: z.enum(["FULL", "PART"]),
  missing: text(500),
});
const togetherSchema = z.object({ point: idSchema, full: z.boolean(), missing: text(500) });

/** Spacing and Markdown marks aside, as the AI may copy without them. */
const plain = (value: string) => value.replace(/[\s*_`|#>\\]+/g, "").toLowerCase();

const hashOf = (row: CaseRow) => createHash("sha256").update(JSON.stringify(textOf(row))).digest("hex").slice(0, 16);

/** Points whose cases fit in one call together. A point with more goes alone. */
function batchPoints(points: StoredPoint[], sizeOf: (testCaseId: string) => number): StoredPoint[][] {
  const batches: { points: StoredPoint[]; cases: Set<string>; chars: number }[] = [];
  for (const point of points) {
    const last = batches.at(-1);
    const ids = point.matches.map((match) => match.testCaseId);
    const extra = ids.filter((id) => !last?.cases.has(id)).reduce((sum, id) => sum + sizeOf(id), 0);
    if (last && last.chars + extra <= TOGETHER_CHARS) {
      last.points.push(point);
      last.chars += extra;
      ids.forEach((id) => last.cases.add(id));
    } else {
      batches.push({ points: [point], cases: new Set(ids), chars: ids.reduce((sum, id) => sum + sizeOf(id), 0) });
    }
  }
  return batches.map((batch) => batch.points);
}

// Started over after a restart, from the document and cases as they are then.
defineJob(KIND, async (job) => {
  const input = coverageCheckSchema.parse(job.input ?? {});
  if (!job.docId) throw notFound("Document");
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: job.docId },
    select: { title: true, content: true, version: true },
  });
  if (!doc) throw notFound("Document");
  const projectId = job.projectId;

  return async ({ token, progress, setResult, throwIfCancelled, signal }) => {
    const readAt = new Date().toISOString();
    const cases = await prisma.testCase.findMany({
      where: { projectId },
      orderBy: { tcId: "asc" },
      select: caseSelect,
    });
    const parts = splitDocument(doc.content, PART_CHARS);
    const batches = batchCases(cases);
    // The last step is whether partial cases add up.
    const steps = parts.length + batches.length + 1;
    let done = 0;
    const step = async () => {
      throwIfCancelled();
      await progress(++done, steps);
    };
    await progress(0, steps);
    const ask = (prompt: string) =>
      askClaude({ token, signal, model: input.model, maxTokens: 32_000, system: SYSTEM, prompt });

    const english = readDevRequest(doc.content) !== null;
    const source = plain(doc.content);
    const points: StoredPoint[] = [];
    for (const part of parts) {
      const prompt = pointsPrompt({ title: doc.title, part, english, earlier: points.map((point) => point.text) });
      for (const found of await askForList(ask, prompt, "points", pointSchema)) {
        const quoted = plain(found.quote);
        points.push({
          id: `P${points.length + 1}`,
          section: found.section || null,
          text: found.text,
          // Shown as the document's words, so only when they are.
          quote: quoted && source.includes(quoted) ? found.quote : null,
          matches: [],
          together: null,
        });
      }
      await step();
    }

    if (points.length > 0) {
      const byId = new Map(points.map((point) => [point.id, point]));
      for (const batch of batches) {
        const byTcId = new Map(batch.map((row) => [row.tcId.toLowerCase(), row]));
        for (const found of await askForList(ask, matchPrompt(doc.title, points, batch), "matches", matchSchema)) {
          const point = byId.get(found.point);
          const row = byTcId.get(found.tcId);
          // A point or case it was not shown, or a pair it already answered for.
          if (!point || !row || point.matches.some((match) => match.testCaseId === row.id)) continue;
          const full = found.covers === "FULL";
          point.matches.push({ testCaseId: row.id, textHash: hashOf(row), full, missing: full ? "" : found.missing });
        }
        await step();
      }

      const rows = new Map(cases.map((row) => [row.id, row]));
      const tcIds = new Map(cases.map((row) => [row.id, row.tcId]));
      const partial = points.filter((point) => point.matches.length > 1 && !point.matches.some((match) => match.full));
      for (const batch of batchPoints(partial, (id) => casesListing([rows.get(id)!]).length)) {
        const ids = new Set(batch.flatMap((point) => point.matches.map((match) => match.testCaseId)));
        const prompt = togetherPrompt(doc.title, batch, [...ids].map((id) => rows.get(id)!), tcIds);
        const list = await askForList(ask, prompt, "points", togetherSchema, (answers) =>
          batch.every((point) => answers.some((answer) => answer.point === point.id)),
        );
        const judged = new Map(list.map((found) => [found.point, found]));
        for (const point of batch) {
          const found = judged.get(point.id)!;
          point.together = { full: found.full, missing: found.full ? "" : found.missing };
        }
        throwIfCancelled();
      }
    }

    const result: StoredCoverage = { docVersion: doc.version, checked: cases.length, readAt, points };
    throwIfCancelled();
    await setResult(result as unknown as Prisma.InputJsonValue);
    await progress(steps, steps);

    if (points.length === 0) return `"${doc.title}" says nothing a tester could check.`;
    const everyCase = new Set(cases.map((row) => row.id));
    const statuses = points.map((point) => pointCoverage(point, everyCase).status);
    const count = (status: (typeof statuses)[number]) => statuses.filter((one) => one === status).length;
    return `"${doc.title}": ${count("COVERED")} of ${points.length} points covered, ${count("PARTLY")} partly, ${count("MISSING")} missing.`;
  };
});

export async function getDocCoverage(docId: string): Promise<DocCoverageDto> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, title: true, version: true },
  });
  if (!doc) throw notFound("Document");
  const { projectId } = doc;
  const [caseCount, pendingDrafts, [job], done] = await Promise.all([
    prisma.testCase.count({ where: { projectId } }),
    prisma.testCaseDraft.count({ where: { projectId, status: "PENDING" } }),
    listJobs(projectId, { kinds: [KIND], docId, limit: 1 }),
    prisma.aiJob.findFirst({
      where: { docId, kind: KIND, status: "SUCCEEDED" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { result: true, finishedAt: true, createdAt: true },
    }),
  ]);
  const base = { docTitle: doc.title, docVersion: doc.version, caseCount, pendingDrafts, job: job ?? null };
  const result = (done?.result ?? null) as unknown as StoredCoverage | null;
  if (!done || !result) return { ...base, report: null };

  const ids = [...new Set(result.points.flatMap((point) => point.matches.map((match) => match.testCaseId)))];
  const [rows, added] = await Promise.all([
    ids.length
      ? prisma.testCase.findMany({
          where: { projectId, id: { in: ids } },
          select: { ...caseSelect, status: true, platform: true },
        })
      : [],
    prisma.testCase.count({ where: { projectId, createdAt: { gt: new Date(result.readAt) } } }),
  ]);
  const current = new Map(rows.map((row) => [row.id, row]));
  return {
    ...base,
    report: {
      docVersion: result.docVersion,
      finishedAt: (done.finishedAt ?? done.createdAt).toISOString(),
      checked: result.checked,
      added,
      points: result.points.map((point) => ({
        id: point.id,
        section: point.section,
        text: point.text,
        quote: point.quote,
        ...pointCoverage(point, current),
        testCases: point.matches.flatMap((match) => {
          const row = current.get(match.testCaseId);
          if (!row) return [];
          return [
            {
              id: row.id,
              tcId: row.tcId,
              title: row.title,
              status: row.status,
              platform: row.platform as Platform,
              full: match.full,
              edited: hashOf(row) !== match.textHash,
            },
          ];
        }),
      })),
    },
  };
}
