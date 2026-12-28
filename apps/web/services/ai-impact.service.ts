import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { badRequest, conflict, notFound } from "@/lib/api";
import { askClaude } from "@/lib/claude";
import { canAcceptDrafts } from "@/lib/permissions";
import { prisma, type Tx } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { readDevRequest } from "@/utils/dev-request";
import {
  carryDecisions,
  countCovered,
  needsTest,
  plannedCoverage,
  pointCoverage,
  settlePoints,
  type StoredCoverage,
  type StoredPoint,
} from "@/utils/doc-coverage";
import { iaPlacement } from "@/utils/ia-placement";
import { addQuestions } from "@/utils/open-questions";
import {
  PLATFORMS,
  PRIORITIES,
  defaultTcIdPrefix,
  impactCheckSchema,
  impactDecisionSchema,
  type AiJobDto,
  type DocImpactDto,
  type IaItemDto,
  type ImpactCheckInput,
  type ImpactDecisionInput,
  type ImpactDecisionResult,
  type ImpactItemDto,
  type ImpactText,
  type Platform,
  type Priority,
  type TestType,
  type CasePolarity,
  splitNegativeType,
} from "@wetestcase/dto";

import {
  VISIBLE_ONLY,
  addMatch,
  askForAnswer,
  askForList,
  batchCases,
  caseSelect,
  casesListing,
  hashOf,
  judgeParts,
  judgeTogether,
  keepAnswers,
  listPoints,
  matchSchema,
  placeOf,
  pointCalls,
  pointLines,
  readList,
  secondLook,
  sameText,
  textOf,
  type Ask,
  type CaseRow,
} from "./ai-doc-check.service";
import { defineJob, enqueueJob, listJobs } from "./ai-job.service";
import { POLARITY_RULE, SUB_MODULE_RULE, draftReplySchema, moduleOutline } from "./ai-requirements.service";
import { addRequirementQuestions } from "./case-questions.service";
import { latestCoverage } from "./doc-coverage.service";
import { currentIaItems } from "./ia.service";
import { reviewDrafts } from "./test-case-draft.service";

/**
 * "Check impact": which test cases a document changes.
 *
 * A new version of a document flags the cases linked to what changed in it,
 * but a change often comes as a document of its own — a development request
 * from WE-ADP Builder — that says nothing about the cases it outdates. Here
 * the AI reads the document against every test case in the project, whatever
 * each was made from, and suggests which to rewrite, which it makes obsolete
 * and which scenarios nothing covers.
 *
 * The same reading answers whether everything the document asks for is tested,
 * so nobody has to ask for that too (ai-coverage.service.ts). It first lists
 * the document's points; then each case is judged against the change and the
 * points together; and new cases are written for the points still not covered.
 * The coverage is kept beside the suggestions and follows what is accepted.
 *
 * It only suggests. QA accepts, edits or skips each one: an update is saved
 * on the case, an obsolete case goes to the Trash, and a new scenario goes to
 * Review drafts like the AI's other drafts. What was decided is kept in the
 * job's result, next to the suggestion.
 */

const KIND = "CHECK_IMPACT";

/** A longer document is refused rather than read in part without saying so. */
const DOC_CHARS = 150_000;
/** Points per call when asking for new scenarios. */
const BATCH_GAPS = 20;
/** Of the drafts' titles listed when asking for new scenarios. */
const TITLES_CHARS = 60_000;
/** Titles of existing cases shown as examples of how the project words them. */
const EXAMPLE_TITLES = 20;

/** A suggestion as stored; `stale` is worked out when it is read. */
type StoredItem = Omit<ImpactItemDto, "stale" | "tcIdStart"> & {
  requirementIds: string[];
  /** ADD: what its draft needs beyond the text. */
  draft: {
    module: string;
    subModule: string | null;
    testType: TestType;
    /** Missing on one written before drafts had it. */
    polarity?: CasePolarity | null;
    priority: Priority;
    platform: Platform;
    /** The IA item it tests, which numbers it. */
    iaCode?: string | null;
  } | null;
  /** ADD, once accepted: its draft, which the coverage follows. */
  draftId?: string;
};

type StoredResult = {
  docVersion: number;
  checked: { tcId: string; title: string }[];
  items: StoredItem[];
  /** Absent on checks from before impact and coverage were one. */
  coverage?: StoredCoverage;
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

export async function startImpactCheck(
  docId: string,
  user: SessionUser,
  input: ImpactCheckInput,
): Promise<AiJobDto> {
  const options = impactCheckSchema.parse(input);
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, title: true, kind: true, iaManaged: true, charCount: true },
  });
  if (!doc) throw notFound("Document");
  if (doc.iaManaged) {
    throw badRequest("The IA flags the test cases of its changed items itself, when it is applied.");
  }
  if (doc.kind === "PRD") {
    throw badRequest("A PRD is product background. Check the FRD or development request that says what changes.");
  }
  if (doc.charCount > DOC_CHARS) {
    throw badRequest(
      `"${doc.title}" is too long to check against the test cases in one go (${Math.round(doc.charCount / 1000)}k characters, at most ${DOC_CHARS / 1000}k). Add the part that changed as its own document.`,
    );
  }
  const [cases, busy] = await Promise.all([
    prisma.testCase.count({ where: { projectId: doc.projectId } }),
    prisma.aiJob.findFirst({
      where: { docId, kind: KIND, status: { in: ["QUEUED", "RUNNING"] } },
      select: { id: true },
    }),
  ]);
  if (cases === 0) throw badRequest("This project has no test cases yet, so there is nothing this document could change.");
  if (busy) throw conflict("This document is already being checked against the test cases.");
  return enqueueJob({ projectId: doc.projectId, kind: KIND, userId: user.id, docId, input: options });
}

const SYSTEM = `You are a senior QA lead. A document describing a change to a product has arrived, and the product already has manual test cases. You find what the change does to them, so QA does not have to read every case.
You judge only by what the document says. You never invent behaviour, and never touch a case the change does not affect: a wrong suggestion costs QA more than none.
You also judge whether the cases test everything the document asks for. There you are strict and literal, going by what a case says and never by what a tester would probably also notice: calling something tested when it is not is the costliest mistake. You answer with JSON only.`;

type DocForPrompt = {
  title: string;
  /** A development request: what is written new for it is in English. */
  devRequest: boolean;
  content: string;
  requirements: { id: string; code: string; title: string }[];
};

function documentBlock(doc: DocForPrompt) {
  const requirements = doc.requirements.length
    ? `
Its requirements, by code:
${doc.requirements.map((req) => `${req.code}: ${req.title}`).join("\n")}
`
    : "";
  return `The document, "${doc.title}":
<document>
${doc.content}
</document>
${requirements}`;
}

const REQUIREMENT_CODES_RULE = (doc: DocForPrompt) =>
  doc.requirements.length
    ? "- requirementCodes: the codes of the document's requirements listed above that the case verifies after the change; [] when none fits."
    : "- requirementCodes: always [].";

function readCasesPrompt(doc: DocForPrompt, points: StoredPoint[], cases: CaseRow[]) {
  return `${documentBlock(doc)}
${
  points.length
    ? `What the document asks for, by id:
<points>
${points.map((point) => `${point.id}: ${point.text}`).join("\n")}
</points>

`
    : ""
}Some of the product's test cases (TC ID | title):
<cases>
${casesListing(cases)}
</cases>

${points.length ? "Answer two questions about these cases.\n\n1. " : ""}Which of these cases does the document affect? For each:
- "UPDATE": the behaviour the case tests still exists, but after the change its text is wrong — a value, message, step, rule or expected result no longer holds.
- "REMOVE": the change takes away the behaviour the case tests, so nothing is left of it to test. When a rewritten case would still be worth running, use UPDATE.
Leave out every case that would still pass and still be right after the change, even when it is about the same screen. An empty list is a good answer.

Rules:
- tcId: exactly as listed.
- reason: one sentence for QA, naming what in the document makes the case wrong.${doc.devRequest ? " In English, as are the questions." : ""}
- title, preconditions, steps, expectedResult (UPDATE only): the full new text of each field that changes, null for each that stays. Change only what the document affects; keep the rest word for word, in the same language, style and numbering. Use the document's exact values. A tester sees only the running product: never put class, parameter or field names from code in a case.
- questions: what the PO has to settle before this case can pass or fail for sure, when the document leaves it open for this case; [] when nothing is open. Do not guess the answer in the case's text.
${REQUIREMENT_CODES_RULE(doc)}
${
  points.length
    ? `
2. Which of these cases check which points? Go through every case for this, also those the document does not affect. A case checks a point only when its steps bring the behaviour about and its expected result would fail if the behaviour were wrong. Being about the same screen or feature is not enough. A case whose expected result contradicts the point does not check it.
${VISIBLE_ONLY}: a case that checks the visible effect in its own words checks the point, and a name from code it does not mention is not missing. Exact messages, values and limits a user sees do have to be checked.
Judge a case you answered UPDATE for by your new text, and list no match for one you answered REMOVE for.

For each match:
- point: the id. tcId: exactly as listed.
- covers: "FULL" when this case alone checks everything the point says, "PART" when it checks only some of it.
- missing: for PART, what of the point it leaves unchecked, in a few words; "" for FULL.
- already: for an UPDATE case, true when its text as listed above, before your rewrite, checks just as much of the point; false when only the new text does. true for every other case.
A case may match several points, or none.
`
    : ""
}
Answer with JSON only, in exactly this shape:
{"affected":[{"tcId":"","action":"UPDATE","reason":"","title":null,"preconditions":null,"steps":null,"expectedResult":null,"questions":[],"requirementCodes":[]}]${points.length ? `,"matches":[{"point":"P1","tcId":"","covers":"FULL","missing":"","already":true}]` : ""}}`;
}

/** Each item with those above it, as "Searchable Branch filter" alone is on two screens. */
function iaLines(items: IaItemDto[]) {
  const byCode = new Map(items.map((item) => [item.code, item]));
  return items
    .filter((item) => item.level !== "MODULE")
    .map((item) => {
      const path: string[] = [];
      for (let at: IaItemDto | undefined = item; at; at = at.parentCode ? byCode.get(at.parentCode) : undefined) {
        path.unshift(at.name.trim());
      }
      return `${item.code}: ${path.join(" > ")}`;
    })
    .join("\n");
}

function newCasesPrompt(options: {
  doc: DocForPrompt;
  project: string;
  modules: string;
  platforms: Platform[];
  gaps: StoredPoint[];
  examples: string;
  drafts: string;
  /** The project's IA, by iaLines; "" without one. */
  ia: string;
}) {
  const { doc, gaps } = options;
  return `Project: ${options.project}
${documentBlock(doc)}
What the document asks for that the project's test cases do not check yet, by id:
<points>
${gaps
  .map((point) => {
    const { status, missing } = plannedCoverage(point);
    const rest = status === "PARTLY" ? `\n    Checked in part already.${missing ? ` Not checked: ${missing}` : ""}` : "";
    return `${pointLines([point])}${rest}`;
  })
  .join("\n")}
</points>

Some titles of the project's test cases, for how it words them:
<titles>
${options.examples}
</titles>
${
  options.drafts
    ? `
Drafts already waiting for review, by title:
<drafts>
${options.drafts}
</drafts>
`
    : ""
}
${
  options.ia
    ? `
The product's IA items, by code:
<ia>
${options.ia}
</ia>
`
    : ""
}Write the test cases that check these points. Together they should leave none of the points unchecked, except one that a waiting draft plainly checks already. One case may check several points when one run of it naturally does; behaviours that could pass or fail apart get a case each. For a point checked in part, write only what is not checked yet. For a limit or a rule, include the negative or boundary check the document itself names. None for behaviour the document does not describe.

Rules:
- Every case can be run by a tester who has only the running product. Leave out what only code or a developer could check. Never put class, token, parameter or field names from code in a case, even when the point names one: say what the tester sees.
- reason: one sentence for QA on what in the document it covers.
- points: the points above it checks, each with covers "FULL" when this case alone checks everything the point says or "PART" when only some of it, and for PART in missing what it leaves unchecked. Only what its expected result would fail on.
- title: the one thing the case checks.
- module: the feature area. Existing modules (reuse a name when one fits): ${options.modules}
- ${SUB_MODULE_RULE}
- platform: one of ${options.platforms.join(", ")}.
- steps: an array of concrete steps with their test data. expectedResult: what the tester sees, with the document's exact values.
- testType: FUNCTIONAL unless another type clearly fits.
- ${POLARITY_RULE}
- priority: one of ${PRIORITIES.join(", ")}, by business impact.
- openQuestions: what the PO has to settle first, one per line starting "- "; empty when nothing is open.
${REQUIREMENT_CODES_RULE(doc)}${
  options.ia
    ? `
- iaItem: the code of the one IA item above whose behaviour the case tests, on the case's own screen: the most specific that fits, or the feature when it spans several under it; "" when none is about it.`
    : ""
}
- Write in ${doc.devRequest ? "English" : "the language of the existing cases"}.

Answer with JSON only, in exactly this shape:
{"newCases":[{"reason":"","points":[{"point":"P1","covers":"FULL","missing":""}],"requirementCodes":[""],${options.ia ? '"iaItem":"",' : ""}"module":"","subModule":"","platform":"","title":"","preconditions":"","steps":[""],"expectedResult":"","openQuestions":"","testType":"FUNCTIONAL","polarity":"POSITIVE","priority":"MEDIUM"}]}`;
}

/** A field's new text; null or left out means it stays. Steps may come as a list. */
const newText = z
  .union([z.string(), z.array(z.string()), z.null()])
  .optional()
  .transform((value) => {
    if (value == null) return null;
    return (Array.isArray(value) ? value.join("\n") : value).trim();
  });

const codes = z
  .array(z.union([z.string(), z.number()]))
  .nullish()
  .transform((list) => (list ?? []).map((code) => String(code).trim()));

const affectedSchema = z.object({
  tcId: z.union([z.string(), z.number()]).transform((value) => String(value).trim()),
  action: z.enum(["UPDATE", "REMOVE"]),
  reason: z.string().trim().min(1).transform((value) => value.slice(0, 1000)),
  title: newText,
  preconditions: newText,
  steps: z
    .union([z.string(), z.array(z.string()), z.null()])
    .optional()
    .transform((value) => {
      if (value == null) return null;
      if (!Array.isArray(value)) return value.trim();
      return value
        .map((step) => step.trim().replace(/^\d+[.)]\s*/, ""))
        .filter(Boolean)
        .map((step, index) => `${index + 1}. ${step}`)
        .join("\n");
    }),
  expectedResult: newText,
  questions: z
    .union([z.array(z.string()), z.string()])
    .nullish()
    .transform((value) =>
      (Array.isArray(value) ? value : (value ?? "").split("\n")).map((q) => q.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean),
    ),
  requirementCodes: codes,
});

const caseMatchSchema = matchSchema.extend({ already: z.boolean().nullish() });

const newCaseExtras = z.object({
  points: z.array(matchSchema.omit({ tcId: true })),
  reason: z.string().trim().catch(""),
  platform: z.enum(PLATFORMS).nullish().catch(null),
  iaItem: z.union([z.string(), z.number()]).nullish().transform((code) => String(code ?? "").trim()),
});

// Started over after a restart, from the document and cases as they are then.
// Nothing is decided on a check that has not finished, so nothing is lost.
defineJob(KIND, async (job) => {
  const input = impactCheckSchema.parse(job.input ?? {});
  if (!job.docId) throw notFound("Document");
  const found = await prisma.requirementDoc.findUnique({
    where: { id: job.docId },
    select: {
      title: true,
      content: true,
      version: true,
      project: { select: { name: true, platforms: true } },
      requirements: {
        where: { status: "ACTIVE" },
        orderBy: { position: "asc" },
        select: { id: true, code: true, title: true },
      },
    },
  });
  if (!found) throw notFound("Document");
  const doc = { ...found, devRequest: readDevRequest(found.content) !== null };
  const projectId = job.projectId;

  return async ({ token, progress, setResult, throwIfCancelled, signal }) => {
    const readAt = new Date().toISOString();
    const [cases, latest] = await Promise.all([
      prisma.testCase.findMany({
        where: { projectId },
        orderBy: { tcId: "asc" },
        select: { ...caseSelect, updatedAt: true },
      }),
      latestCoverage({ projectId, docId: job.docId! }),
    ]);
    // Its own suggestions replace the last ones, so nothing waits for those.
    const last = latest.get(job.docId!);
    const kept = keepAnswers(last, doc.version, cases, { waiting: false });
    const batches = batchCases(cases);
    // The last step is the new scenarios, and whether partial cases add up.
    const steps = (kept ? 0 : pointCalls(doc.content)) + batches.length + 1;
    let done = 0;
    const step = async () => {
      throwIfCancelled();
      await progress(++done, steps);
    };
    await progress(0, steps);

    const idByCode = new Map(doc.requirements.map((req) => [req.code, req.id]));
    const linked = (named: string[]) => {
      const known = [...new Set(named)].filter((code) => idByCode.has(code));
      return { requirementCodes: known, requirementIds: known.map((code) => idByCode.get(code)!) };
    };
    const ask: Ask = (prompt) =>
      askClaude({ token, signal, model: input.model, maxTokens: 32_000, system: SYSTEM, prompt });

    const points = kept?.points ?? (await listPoints(ask, doc, step));
    if (!kept && last) carryDecisions(last.points, points);
    const regrouped = kept?.regrouped ?? new Set<string>();
    const read: Record<string, string[]> = {};
    const pointById = new Map(points.map((point) => [point.id, point]));
    const items: StoredItem[] = [];
    const checked: StoredResult["checked"] = [];
    /** Each case as it will read once its suggestion is accepted. */
    const rows = new Map<string, CaseRow>(cases.map((row) => [row.id, row]));

    for (const batch of batches) {
      const answer = await askForAnswer(ask, readCasesPrompt(doc, points, batch), (reply) => ({
        affected: readList(reply, "affected", affectedSchema),
        matches: points.length ? readList(reply, "matches", caseMatchSchema) : [],
      }));
      const byTcId = new Map(batch.map((row) => [row.tcId.toLowerCase(), row]));
      const answered = new Map<string, StoredItem | null>();
      for (const found of answer.affected) {
        const row = byTcId.get(found.tcId.toLowerCase());
        // Not a case it was shown, or one it already answered for.
        if (!row || answered.has(row.id)) continue;
        const before = textOf(row);
        const update = found.action === "UPDATE";
        const after: ImpactText | null = update
          ? {
              title: found.title || before.title,
              preconditions: found.preconditions ?? before.preconditions,
              steps: found.steps ?? before.steps,
              expectedResult: found.expectedResult ?? before.expectedResult,
            }
          : null;
        // Nothing would change and nothing is asked: not a suggestion.
        if (after && sameText(before, after) && found.questions.length === 0) {
          answered.set(row.id, null);
          continue;
        }
        const item: StoredItem = {
          id: `i${items.length + 1}`,
          action: found.action,
          testCaseId: row.id,
          tcId: row.tcId,
          place: placeOf(row.module.name, row.subModule),
          reason: found.reason,
          before,
          after,
          questions: update ? found.questions : [],
          ...linked(update ? found.requirementCodes : []),
          draft: null,
          decision: null,
        };
        items.push(item);
        answered.set(row.id, item);
        if (after) rows.set(row.id, { ...row, ...after });
      }

      // A case this check rewrites or drops is judged by that; any other whose
      // text was judged before keeps its answer.
      const settled = new Set<string>();
      /** Point and case pairs the text already checked at the last check. */
      const already = new Set<string>();
      for (const row of batch) {
        const item = answered.get(row.id);
        read[row.id] = [...new Set([...(kept?.read[row.id] ?? []), hashOf(row), hashOf(rows.get(row.id)!)])];
        const replaced = item?.action === "REMOVE" || hashOf(rows.get(row.id)!) !== hashOf(row);
        if (!replaced) {
          if (kept?.judged.has(row.id)) settled.add(row.id);
          continue;
        }
        for (const point of points) {
          const left = point.matches.filter((match) => match.testCaseId !== row.id);
          if (left.length === point.matches.length) continue;
          point.matches = left;
          regrouped.add(point.id);
          already.add(`${point.id} ${row.id}`);
        }
      }

      for (const found of answer.matches) {
        const point = pointById.get(found.point);
        const row = byTcId.get(found.tcId);
        // A point or case it was not shown, or a pair it already answered for.
        if (!point || !row || settled.has(row.id) || point.matches.some((match) => match.testCaseId === row.id)) continue;
        const item = answered.get(row.id);
        if (item?.action === "REMOVE") continue;
        const full = found.covers === "FULL";
        // Only a new text can make a case check what it did not before.
        const rewritten = item?.after && !sameText(item.before!, item.after);
        const before = found.already || already.has(`${point.id} ${row.id}`) ? hashOf(row) : null;
        addMatch(
          point,
          {
            testCaseId: row.id,
            textHash: hashOf(rows.get(row.id)!),
            full,
            missing: full ? "" : found.missing,
            ...(rewritten ? { suggestion: { itemId: item.id, beforeHash: before, isNew: false } } : {}),
          },
          regrouped,
        );
      }
      checked.push(...batch.map((row) => ({ tcId: row.tcId, title: row.title })));
      await step();
    }

    /** The cases of a point, suggested ones included, for judging them together. */
    const newRows = new Map<string, CaseRow>();
    const casesOf = (point: StoredPoint) =>
      point.matches.map((match) =>
        match.suggestion?.isNew ? newRows.get(match.suggestion.itemId)! : rows.get(match.testCaseId)!,
      );
    const inParts = (point: StoredPoint) => point.matches.length > 1 && !point.matches.some((match) => match.full);

    await judgeParts(ask, doc.title, points, regrouped, (id) => rows.get(id)!);
    const textBefore = new Map(cases.map((row) => [row.id, hashOf(row)]));
    await secondLook(ask, doc.title, points, {
      platforms: doc.project.platforms as Platform[],
      rowOf: (id) => rows.get(id)!,
      changed: (id) => !kept?.judged.has(id) || hashOf(rows.get(id)!) !== textBefore.get(id),
      regrouped,
    });
    throwIfCancelled();

    const gaps = points.filter((point) => needsTest(plannedCoverage(point).status));
    if (gaps.length > 0) {
      const [modules, iaItems, pending] = await Promise.all([
        moduleOutline(projectId),
        currentIaItems(projectId),
        prisma.testCaseDraft.findMany({
          where: { projectId, status: "PENDING" },
          orderBy: { createdAt: "asc" },
          select: { title: true },
        }),
      ]);
      const platforms = doc.project.platforms as Platform[];
      const newCaseSchema = z.unknown().transform((value, ctx) => {
        const text = draftReplySchema.safeParse(value);
        const extras = newCaseExtras.safeParse(value);
        if (!text.success || !extras.success) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "new case" });
          return z.NEVER;
        }
        return { ...text.data, ...extras.data };
      });
      for (let start = 0; start < gaps.length; start += BATCH_GAPS) {
        const batch = gaps.slice(start, start + BATCH_GAPS);
        const prompt = newCasesPrompt({
          doc,
          project: doc.project.name,
          modules,
          platforms,
          gaps: batch,
          examples: cases
            .slice(0, EXAMPLE_TITLES)
            .map((row) => row.title)
            .join("\n"),
          drafts: [...pending.map((draft) => draft.title), ...[...newRows.values()].map((row) => row.title)]
            .join("\n")
            .slice(0, TITLES_CHARS),
          ia: iaLines(iaItems),
        });
        for (const found of await askForList(ask, prompt, "newCases", newCaseSchema)) {
          const id = `i${items.length + 1}`;
          // Numbered and placed as a case drafted from that IA item.
          const iaItem = iaItems.find((item) => item.code === found.iaItem && item.level !== "MODULE");
          const placed = iaItem ? iaPlacement(iaItems, iaItem.code) : null;
          const moduleName = placed?.module ?? found.module;
          const subModule = placed ? placed.subModule : found.subModule;
          const after: ImpactText = {
            title: found.title,
            preconditions: found.preconditions ?? "",
            steps: found.steps ?? "",
            expectedResult: found.expectedResult ?? "",
          };
          items.push({
            id,
            action: "ADD",
            testCaseId: null,
            tcId: null,
            place: placeOf(moduleName, subModule),
            reason: found.reason,
            before: null,
            after,
            questions: (found.openQuestions ?? "")
              .split("\n")
              .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
              .filter(Boolean),
            ...linked(found.requirementCodes),
            draft: {
              module: moduleName,
              subModule,
              iaCode: placed ? iaItem!.code : null,
              testType: found.testType,
              polarity: found.polarity,
              priority: found.priority,
              platform: found.platform && platforms.includes(found.platform) ? found.platform : (platforms[0] ?? "WEB"),
            },
            decision: null,
          });
          newRows.set(id, {
            id,
            tcId: `NEW-${newRows.size + 1}`,
            subModule,
            module: { name: moduleName },
            ...after,
          });
          for (const match of found.points) {
            const point = batch.find((one) => one.id === match.point);
            if (!point || point.matches.some((one) => one.suggestion?.itemId === id)) continue;
            const full = match.covers === "FULL";
            point.matches.push({
              testCaseId: "",
              textHash: hashOf(after),
              full,
              missing: full ? "" : match.missing,
              suggestion: { itemId: id, beforeHash: null, isNew: true },
            });
          }
        }
        throwIfCancelled();
      }
      const joined = gaps.filter((point) => inParts(point) && point.matches.some((match) => match.suggestion?.isNew));
      const withNew = await judgeTogether(ask, doc.title, joined, casesOf);
      for (const point of joined) point.withNew = withNew.get(point.id)!;
    }

    const coverage: StoredCoverage = { docVersion: doc.version, checked: cases.length, readAt, points, read };
    const result: StoredResult = { docVersion: doc.version, checked, items, coverage };
    throwIfCancelled();
    await setResult(result as unknown as Prisma.InputJsonValue);
    await progress(steps, steps);

    const count = (action: StoredItem["action"]) => items.filter((item) => item.action === action).length;
    const states = new Map(items.map((item) => [item.id, { decision: null, draft: null }]));
    const { covered: now, total } = countCovered(settlePoints(points, states, rows).map((point) => pointCoverage(point).status));
    const planned = countCovered(points.map((point) => plannedCoverage(point).status)).covered;
    const tested = points.length
      ? ` ${now} of ${total} points covered${planned > now ? `, ${planned} once the suggestions are accepted` : ""}.`
      : "";
    const lead = `Checked ${plural(cases.length, "test case")} against "${doc.title}"`;
    if (items.length === 0) return `${lead}: none is affected, and no new scenario is needed.${tested}`;
    return `${lead}: ${count("UPDATE")} to update, ${count("REMOVE")} no longer needed, ${count("ADD")} new.${tested} Review them before anything changes.`;
  };
});

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

/** The latest finished check of a document: the one whose suggestions count. */
function latestCheck(client: Tx | typeof prisma, docId: string) {
  return client.aiJob.findFirst({
    where: { docId, kind: KIND, status: "SUCCEEDED" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, result: true, finishedAt: true, createdAt: true },
  });
}

/** Whether a suggestion still fits the case it was made for. */
function staleness(item: StoredItem, current: Map<string, CaseRow>): ImpactItemDto["stale"] {
  if (!item.testCaseId || item.decision) return null;
  const row = current.get(item.testCaseId);
  if (!row) return "GONE";
  return sameText(textOf(row), item.before!) ? null : "CHANGED";
}

function toItemDto(item: StoredItem, stale: ImpactItemDto["stale"]): ImpactItemDto {
  const { id, action, testCaseId, tcId, place, reason, before, after, questions, requirementCodes, decision, draft } = item;
  const tcIdStart = draft
    ? `TC-${draft.iaCode ?? defaultTcIdPrefix(draft.module, requirementCodes[0])}-`
    : null;
  return { id, action, testCaseId, tcId, place, tcIdStart, reason, before, after, questions, requirementCodes, decision, stale };
}

async function currentCases(client: Tx | typeof prisma, projectId: string, items: StoredItem[]) {
  const ids = items.flatMap((item) => (item.testCaseId && !item.decision ? [item.testCaseId] : []));
  const rows = ids.length
    ? await client.testCase.findMany({ where: { projectId, id: { in: ids } }, select: caseSelect })
    : [];
  return new Map(rows.map((row) => [row.id, row]));
}

export async function getDocImpact(docId: string): Promise<DocImpactDto> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, title: true, version: true },
  });
  if (!doc) throw notFound("Document");
  const [caseCount, [job], done] = await Promise.all([
    prisma.testCase.count({ where: { projectId: doc.projectId } }),
    listJobs(doc.projectId, { kinds: [KIND], docId, limit: 1 }),
    latestCheck(prisma, docId),
  ]);
  const result = (done?.result ?? null) as unknown as StoredResult | null;
  const current = await currentCases(prisma, doc.projectId, result?.items ?? []);
  return {
    docTitle: doc.title,
    docVersion: doc.version,
    caseCount,
    job: job ?? null,
    review:
      done && result
        ? {
            jobId: done.id,
            docVersion: result.docVersion,
            finishedAt: (done.finishedAt ?? done.createdAt).toISOString(),
            checked: result.checked,
            items: result.items.map((item) => toItemDto(item, staleness(item, current))),
          }
        : null,
  };
}

/**
 * QA's decision on some suggestions. Each accepted one is applied here:
 *
 * - UPDATE saves the text on the case, links it to the document's
 *   requirements it now verifies, and clears its "requirement changed" flags.
 * - REMOVE moves the case to the Trash, where it can be restored.
 * - ADD makes a draft, which becomes a test case straight away when the person
 *   may accept drafts and the PO verified its requirements. Else it waits in
 *   Test case drafts.
 *
 * A suggestion already decided, or whose case changed since the check, is
 * left alone and counted: accepting it would undo someone's work.
 */
export async function decideImpact(
  docId: string,
  user: SessionUser,
  input: ImpactDecisionInput,
): Promise<ImpactDecisionResult> {
  const { jobId, itemIds, action, text } = impactDecisionSchema.parse(input);

  const drafted: { id: string; requirementIds: string[] }[] = [];
  const { projectId, tally } = await prisma.$transaction(
    async (tx) => {
      // Two people deciding at once: the second waits, then sees the first's decisions.
      await tx.$queryRaw`SELECT "id" FROM "AiJob" WHERE "id" = ${jobId} FOR UPDATE`;
      const [doc, done] = await Promise.all([
        tx.requirementDoc.findUnique({ where: { id: docId }, select: { projectId: true, version: true } }),
        latestCheck(tx, docId),
      ]);
      if (!doc) throw notFound("Document");
      if (!done || done.id !== jobId) {
        throw conflict("This document was checked again since. Reload to see the latest suggestions.");
      }
      const result = done.result as unknown as StoredResult;
      if (action === "accept" && result.docVersion !== doc.version) {
        throw conflict(
          `These suggestions are from version ${result.docVersion} of the document, which is now version ${doc.version}. Check it again first.`,
        );
      }

      const wanted = new Set(itemIds);
      const current = await currentCases(tx, doc.projectId, result.items);
      const requirements = new Set(
        (
          await tx.requirement.findMany({
            where: { docId, status: "ACTIVE" },
            select: { id: true },
          })
        ).map((req) => req.id),
      );
      const tally: ImpactDecisionResult = { accepted: 0, created: 0, skipped: 0, left: 0 };

      for (const item of result.items) {
        if (!wanted.has(item.id)) continue;
        if (item.decision || (action === "accept" && staleness(item, current))) {
          tally.left += 1;
          continue;
        }
        if (action === "accept") {
          const requirementIds = item.requirementIds.filter((id) => requirements.has(id));
          if (text && item.action !== "UPDATE") throw badRequest("Only an update can be edited here.");
          if (item.action === "UPDATE") {
            const after = text
              ? textOf(text)
              : item.after!;
            await applyUpdate(tx, item, after, requirementIds);
            // What was saved, so the review shows it as it is.
            item.after = after;
          } else if (item.action === "REMOVE") {
            await tx.testCase.updateMany({
              where: { id: item.testCaseId! },
              data: { deletedAt: new Date(), deletedById: user.id },
            });
          } else {
            const labels = splitNegativeType(item.draft!) as NonNullable<StoredItem["draft"]>;
            const { id } = await tx.testCaseDraft.create({
              data: {
                projectId: doc.projectId,
                jobId,
                origin: "REQUIREMENTS",
                moduleName: item.draft!.module,
                subModule: item.draft!.subModule,
                tcIdPrefix: item.draft!.iaCode ?? null,
                title: item.after!.title,
                preconditions: item.after!.preconditions || null,
                steps: item.after!.steps || null,
                expectedResult: item.after!.expectedResult || null,
                openQuestions: addQuestions(null, item.questions.join("\n")),
                testType: labels.testType,
                polarity: labels.polarity ?? null,
                priority: item.draft!.priority,
                platform: item.draft!.platform,
                requirementIds,
              },
              select: { id: true },
            });
            item.draftId = id;
            drafted.push({ id, requirementIds });
          }
          tally.accepted += 1;
        } else {
          tally.skipped += 1;
        }
        item.decision = {
          action: action === "accept" ? "ACCEPTED" : "SKIPPED",
          byName: user.name,
          at: new Date().toISOString(),
        };
      }
      if (tally.accepted + tally.skipped > 0) {
        await tx.aiJob.update({
          where: { id: jobId },
          data: { result: result as unknown as Prisma.InputJsonValue },
        });
      }
      return { projectId: doc.projectId, tally };
    },
    // "Accept all" on a large change is a few hundred small writes.
    { timeout: 60_000 },
  );

  if (drafted.length > 0 && canAcceptDrafts(user.role)) {
    const unverified = new Set(
      (
        await prisma.requirement.findMany({
          where: { id: { in: drafted.flatMap((draft) => draft.requirementIds) }, verifiedAt: null },
          select: { id: true },
        })
      ).map((req) => req.id),
    );
    const ids = drafted.filter((draft) => !draft.requirementIds.some((id) => unverified.has(id))).map((draft) => draft.id);
    if (ids.length > 0) {
      try {
        tally.created = (await reviewDrafts(projectId, user.id, { ids, action: "accept" })).accepted.length;
      } catch (error) {
        // The decision is saved already: they wait in Test case drafts, which says why.
        console.warn(`[impact] accepted drafts left to review: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
  return tally;
}

async function applyUpdate(tx: Tx, item: StoredItem, after: ImpactText, requirementIds: string[]) {
  const testCaseId = item.testCaseId!;
  if (requirementIds.length) {
    await tx.testCaseRequirement.createMany({
      data: requirementIds.map((requirementId) => ({ testCaseId, requirementId })),
      skipDuplicates: true,
    });
  }
  // Rewritten against the change: as when a person edits it.
  await tx.testCaseRequirement.updateMany({
    where: { testCaseId, requirementChangedAt: { not: null } },
    data: { requirementChangedAt: null },
  });
  const row = await tx.testCase.findUniqueOrThrow({
    where: { id: testCaseId },
    select: {
      openQuestions: true,
      requirements: { orderBy: { createdAt: "asc" }, take: 1, select: { requirementId: true } },
    },
  });
  // Open questions are kept on the requirement a case verifies, where the PO
  // reads them; on the case itself only when it verifies none.
  const holder = requirementIds[0] ?? row.requirements[0]?.requirementId;
  const questions = item.questions.join("\n");
  if (holder) await addRequirementQuestions(tx, holder, questions);
  await tx.testCase.update({
    where: { id: testCaseId },
    data: {
      title: after.title,
      preconditions: after.preconditions || null,
      steps: after.steps || null,
      expectedResult: after.expectedResult || null,
      ...(holder ? {} : { openQuestions: addQuestions(row.openQuestions, questions) }),
    },
  });
}
