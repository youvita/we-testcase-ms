import type { Prisma } from "@prisma/client";

import { badRequest, conflict, notFound } from "@/lib/api";
import { askClaude } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { readDevRequest } from "@/utils/dev-request";
import { pointCoverage, type StoredCoverage, type StoredPoint } from "@/utils/doc-coverage";
import {
  coverageCheckSchema,
  type AiJobDto,
  type CoverageCheckInput,
  type DocCoverageDto,
  type Platform,
} from "@wetestcase/dto";

import {
  VISIBLE_ONLY,
  addMatch,
  askForList,
  batchCases,
  caseSelect,
  casesListing,
  hashOf,
  judgeParts,
  keepAnswers,
  listPoints,
  matchSchema,
  pointCalls,
  pointLines,
  type CaseRow,
} from "./ai-doc-check.service";
import { defineJob, enqueueJob, listJobs } from "./ai-job.service";
import { latestCoverage } from "./doc-coverage.service";

/**
 * "Test coverage" of a document: every point it makes that can be tested, and
 * the test cases that check each.
 *
 * Cases drafted from a development request that went into the IA are linked to
 * the IA's items, and an imported case to nothing, so the links cannot say
 * whether a document is tested. Here the AI lists the document's points, then
 * reads every test case in the project against them. It is a report: no case,
 * link or requirement is changed by it.
 *
 * "Check impact", which runs when a development request is uploaded, works the
 * coverage out while it reads the same cases (ai-impact.service.ts). The check
 * here is for doing it again on its own, once cases were added or edited, and
 * leaves the impact's suggestions as they are. It keeps the last answers for
 * what did not change and reads only new and edited cases, unless told to
 * start over (keepAnswers).
 */

const KIND = "CHECK_COVERAGE";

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
      where: { docId, kind: { in: [KIND, "CHECK_IMPACT"] }, status: { in: ["QUEUED", "RUNNING"] } },
      select: { kind: true },
    }),
  ]);
  if (cases === 0) throw badRequest("This project has no test cases yet.");
  if (busy?.kind === "CHECK_IMPACT") {
    throw conflict("This document's impact is being checked, which works out its coverage too.");
  }
  if (busy) throw conflict("This document's coverage is already being checked.");
  return enqueueJob({ projectId: doc.projectId, kind: KIND, userId: user.id, docId, input: options });
}

const SYSTEM = `You are a senior QA lead checking whether a product's manual test cases test everything a document asks for.
You are strict and literal: you judge only by what the document and the test cases say, never by what a tester would probably also notice. Calling something tested when it is not is the costliest mistake. You answer with JSON only.`;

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

  return async ({ jobId, token, progress, setResult, throwIfCancelled, signal }) => {
    const readAt = new Date().toISOString();
    const [cases, latest] = await Promise.all([
      prisma.testCase.findMany({
        where: { projectId },
        orderBy: { tcId: "asc" },
        select: { ...caseSelect, updatedAt: true },
      }),
      input.fresh ? null : latestCoverage({ projectId, docId: job.docId! }),
    ]);
    const last = latest?.get(job.docId!);
    const kept = keepAnswers(last, doc.version, cases, { waiting: true });
    const unread = kept ? cases.filter((row) => !kept.judged.has(row.id)) : cases;
    const batches = batchCases(unread);
    // The last step is whether partial cases add up.
    const steps = (kept ? 0 : pointCalls(doc.content)) + batches.length + 1;
    let done = 0;
    const step = async () => {
      throwIfCancelled();
      await progress(++done, steps);
    };
    await progress(0, steps);
    const ask = (prompt: string) =>
      askClaude({ token, signal, model: input.model, maxTokens: 32_000, system: SYSTEM, prompt });

    const points =
      kept?.points ?? (await listPoints(ask, { ...doc, devRequest: readDevRequest(doc.content) !== null }, step));
    const read = { ...kept?.read };
    const regrouped = kept?.regrouped ?? new Set<string>();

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
          addMatch(
            point,
            { testCaseId: row.id, textHash: hashOf(row), full, missing: full ? "" : found.missing },
            regrouped,
          );
        }
        for (const row of batch) read[row.id] = [hashOf(row)];
        await step();
      }

      // A case with an update waiting was matched by its new text.
      const rows = new Map<string, CaseRow>(cases.map((row) => [row.id, row]));
      for (const match of points.flatMap((point) => point.matches)) {
        const after = match.suggestion && last?.items.get(match.suggestion.itemId)?.after;
        if (after && match.testCaseId) rows.set(match.testCaseId, { ...rows.get(match.testCaseId)!, ...after });
      }
      await judgeParts(ask, doc.title, points, regrouped, (id) => rows.get(id)!);
    }

    const result: StoredCoverage = {
      docVersion: doc.version,
      checked: cases.length,
      readAt,
      points,
      read,
      ...(kept && last?.impactJobId ? { impactJobId: last.impactJobId } : {}),
    };
    throwIfCancelled();
    await setResult(result as unknown as Prisma.InputJsonValue);
    await progress(steps, steps);

    if (points.length === 0) return `"${doc.title}" says nothing a tester could check.`;
    // As it stands, not as it would with every suggestion accepted.
    const now = (await latestCoverage({ projectId, docId: job.docId!, jobId })).get(job.docId!)!.points;
    const statuses = now.map((point) => pointCoverage(point).status);
    const count = (status: (typeof statuses)[number]) => statuses.filter((one) => one === status).length;
    const what = !kept
      ? ""
      : unread.length === 0
        ? " No test case was added or edited since the last check."
        : ` Read ${unread.length} new or edited test case${unread.length === 1 ? "" : "s"}; the rest is as before.`;
    return `"${doc.title}": ${count("COVERED")} of ${points.length} points covered, ${count("PARTLY")} partly, ${count("MISSING")} missing.${what}`;
  };
});

export async function getDocCoverage(docId: string): Promise<DocCoverageDto> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, title: true, version: true },
  });
  if (!doc) throw notFound("Document");
  const { projectId } = doc;
  const [caseCount, pendingDrafts, [job], latest] = await Promise.all([
    prisma.testCase.count({ where: { projectId } }),
    prisma.testCaseDraft.count({ where: { projectId, status: "PENDING" } }),
    // An impact check works out the coverage too.
    listJobs(projectId, { kinds: [KIND, "CHECK_IMPACT"], docId, limit: 1 }),
    latestCoverage({ projectId, docId }),
  ]);
  const base = { docTitle: doc.title, docVersion: doc.version, caseCount, pendingDrafts, job: job ?? null };
  const result = latest.get(docId);
  if (!result) return { ...base, report: null };

  const ids = [...new Set(result.points.flatMap((point) => point.matches.flatMap((match) => match.testCaseId || [])))];
  const [rows, added] = await Promise.all([
    ids.length
      ? prisma.testCase.findMany({
          where: { projectId, id: { in: ids } },
          select: { ...caseSelect, status: true, platform: true },
        })
      : [],
    prisma.testCase.count({
      where: { projectId, createdAt: { gt: new Date(result.readAt) }, id: { notIn: result.madeFromIt } },
    }),
  ]);
  const current = new Map(rows.map((row) => [row.id, row]));
  return {
    ...base,
    report: {
      docVersion: result.docVersion,
      finishedAt: result.finishedAt.toISOString(),
      checked: result.checked,
      added,
      points: result.points.map((point) => ({
        id: point.id,
        section: point.section,
        text: point.text,
        quote: point.quote,
        ...pointCoverage(point),
        suggested: point.matches.filter((match) => match.waiting === "SUGGESTION").length,
        drafted: point.matches.filter((match) => match.waiting === "DRAFT").length,
        testCases: point.matches.flatMap((match) => {
          const row = match.counts ? current.get(match.testCaseId) : undefined;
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
