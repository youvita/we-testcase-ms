import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { badRequest, conflict, notFound } from "@/lib/api";
import { AiError, askClaude, parseJsonReply } from "@/lib/claude";
import { prisma, type Tx } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { readDevRequest } from "@/utils/dev-request";
import { addQuestions } from "@/utils/open-questions";
import {
  PLATFORMS,
  PRIORITIES,
  impactCheckSchema,
  impactDecisionSchema,
  type AiJobDto,
  type DocImpactDto,
  type ImpactCheckInput,
  type ImpactDecisionInput,
  type ImpactDecisionResult,
  type ImpactItemDto,
  type ImpactText,
  type Platform,
  type Priority,
  type TestType,
} from "@wetestcase/dto";

import { defineJob, enqueueJob, listJobs } from "./ai-job.service";
import { SUB_MODULE_RULE, draftReplySchema, moduleOutline } from "./ai-requirements.service";
import { addRequirementQuestions } from "./case-questions.service";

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
 * It only suggests. QA accepts, edits or skips each one: an update is saved
 * on the case, an obsolete case goes to the Trash, and a new scenario goes to
 * Review drafts like the AI's other drafts. What was decided is kept in the
 * job's result, next to the suggestion.
 */

const KIND = "CHECK_IMPACT";

/** Per AI call: cases go in whole, so none is judged on half its steps. */
const BATCH_CASES = 20;
const BATCH_CHARS = 40_000;
/** A longer document is refused rather than read in part without saying so. */
const DOC_CHARS = 150_000;
/** Of the titles listed when asking for new scenarios. */
const TITLES_CHARS = 120_000;

/** A suggestion as stored; `stale` is worked out when it is read. */
type StoredItem = Omit<ImpactItemDto, "stale"> & {
  requirementIds: string[];
  /** ADD: what its draft needs beyond the text. */
  draft: { module: string; subModule: string | null; testType: TestType; priority: Priority; platform: Platform } | null;
};

type StoredResult = {
  docVersion: number;
  checked: { tcId: string; title: string }[];
  items: StoredItem[];
};

export const caseSelect = {
  id: true,
  tcId: true,
  title: true,
  subModule: true,
  preconditions: true,
  steps: true,
  expectedResult: true,
  module: { select: { name: true } },
} satisfies Prisma.TestCaseSelect;

export type CaseRow = Prisma.TestCaseGetPayload<{ select: typeof caseSelect }>;

const FIELDS = ["title", "preconditions", "steps", "expectedResult"] as const;

export const textOf = (row: Pick<CaseRow, (typeof FIELDS)[number]>): ImpactText => ({
  title: row.title.trim(),
  preconditions: (row.preconditions ?? "").trim(),
  steps: (row.steps ?? "").trim(),
  expectedResult: (row.expectedResult ?? "").trim(),
});

const sameText = (a: ImpactText, b: ImpactText) => FIELDS.every((field) => a[field] === b[field]);

const placeOf = (module: string, subModule: string | null) => (subModule ? `${module} › ${subModule}` : module);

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
You judge only by what the document says. You never invent behaviour, and never touch a case the change does not affect: a wrong suggestion costs QA more than none. You answer with JSON only.`;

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

export function casesListing(cases: CaseRow[]) {
  return cases
    .map((row) => {
      const text = textOf(row);
      return `=== ${row.tcId} | ${text.title}
Listed under: ${placeOf(row.module.name, row.subModule)}
Preconditions:
${text.preconditions || "(none)"}
Steps:
${text.steps || "(none)"}
Expected result:
${text.expectedResult || "(none)"}`;
    })
    .join("\n\n");
}

function affectedPrompt(doc: DocForPrompt, cases: CaseRow[]) {
  return `${documentBlock(doc)}
Some of the product's test cases (TC ID | title):
<cases>
${casesListing(cases)}
</cases>

Which of these cases does the document affect? For each:
- "UPDATE": the behaviour the case tests still exists, but after the change its text is wrong — a value, message, step, rule or expected result no longer holds.
- "REMOVE": the change takes away the behaviour the case tests, so nothing is left of it to test. When a rewritten case would still be worth running, use UPDATE.
Leave out every case that would still pass and still be right after the change, even when it is about the same screen. An empty list is a good answer.

Rules:
- tcId: exactly as listed.
- reason: one sentence for QA, naming what in the document makes the case wrong.${doc.devRequest ? " In English, as are the questions." : ""}
- title, preconditions, steps, expectedResult (UPDATE only): the full new text of each field that changes, null for each that stays. Change only what the document affects; keep the rest word for word, in the same language, style and numbering. Use the document's exact values. A tester sees only the running product: never put class, parameter or field names from code in a case.
- questions: what the PO has to settle before this case can pass or fail for sure, when the document leaves it open for this case; [] when nothing is open. Do not guess the answer in the case's text.
${REQUIREMENT_CODES_RULE(doc)}

Answer with JSON only, in exactly this shape:
{"affected":[{"tcId":"","action":"UPDATE","reason":"","title":null,"preconditions":null,"steps":null,"expectedResult":null,"questions":[],"requirementCodes":[]}]}`;
}

function newCasesPrompt(options: {
  doc: DocForPrompt;
  project: string;
  modules: string;
  platforms: Platform[];
  titles: string;
  updated: StoredItem[];
}) {
  const { doc, updated } = options;
  return `Project: ${options.project}
${documentBlock(doc)}
The project's test cases, and drafts waiting for review, by title:
<titles>
${options.titles}
</titles>
${
  updated.length
    ? `
These cases are being rewritten for this document already, to this expected result:
${updated.map((item) => `${item.tcId} | ${item.after!.title}\n${item.after!.expectedResult}`).join("\n\n")}
`
    : ""
}
Which scenarios does the document call for that no case above covers? Write a test case for each: the change's completion conditions first, then the negative, boundary and unchanged-behaviour checks the document itself names. Not one that is already covered, and none for behaviour the document does not describe. An empty list is a good answer.

Rules:
- Every case can be run by a tester who has only the running product. Leave out what only code or a developer could check.
- reason: one sentence for QA on what in the document it covers.
- title: the one thing the case checks.
- module: the feature area. Existing modules (reuse a name when one fits): ${options.modules}
- ${SUB_MODULE_RULE}
- platform: one of ${options.platforms.join(", ")}.
- steps: an array of concrete steps with their test data. expectedResult: what the tester sees, with the document's exact values.
- testType: FUNCTIONAL unless another type clearly fits. priority: one of ${PRIORITIES.join(", ")}, by business impact.
- openQuestions: what the PO has to settle first, one per line starting "- "; empty when nothing is open.
${REQUIREMENT_CODES_RULE(doc)}
- Write in ${doc.devRequest ? "English" : "the language of the existing cases"}.

Answer with JSON only, in exactly this shape:
{"newCases":[{"reason":"","requirementCodes":[""],"module":"","subModule":"","platform":"","title":"","preconditions":"","steps":[""],"expectedResult":"","openQuestions":"","testType":"FUNCTIONAL","priority":"MEDIUM"}]}`;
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

const newCaseExtras = z.object({
  reason: z.string().trim().catch(""),
  platform: z.enum(PLATFORMS).nullish().catch(null),
});

/**
 * The reply's list. One entry that cannot be read fails the check: leaving it
 * out would tell QA a case was fine when the AI said it was not.
 */
function readList<T>(reply: string, key: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T[] {
  const list = (parseJsonReply(reply) as Record<string, unknown>)[key];
  const parsed = z.array(schema).safeParse(list);
  if (!parsed.success) {
    throw new AiError("Part of the AI's answer could not be read, so the check is incomplete. Try again.");
  }
  return parsed.data;
}

/** Times one answer is asked for before the check gives up. */
const ANSWER_ATTEMPTS = 3;

/**
 * Ask for a list, and again when the answer cannot be read. A check of
 * hundreds of cases is dozens of answers, and one with a stray quote mark in
 * it should not throw the others away. A request that itself fails is not
 * repeated: the bridge or the subscription is the problem then.
 */
export async function askForList<T>(
  ask: (prompt: string) => Promise<string>,
  prompt: string,
  key: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  /** False when the list, though readable, leaves something out. */
  complete: (list: T[]) => boolean = () => true,
): Promise<T[]> {
  for (let attempt = 1; ; attempt += 1) {
    const reply = await ask(
      attempt === 1
        ? prompt
        : `${prompt}

An earlier answer to this could not be read. Give the whole answer as one valid JSON object of exactly that shape, with nothing left out: inside strings write \\" for a quote mark and \\n for a line break.`,
    );
    try {
      const list = readList(reply, key, schema);
      if (!complete(list)) throw new AiError("The AI's answer left something out, so the check is incomplete. Try again.");
      return list;
    } catch (error) {
      if (!(error instanceof AiError) || attempt >= ANSWER_ATTEMPTS) throw error;
      console.warn(`[ai-check] unreadable "${key}" answer, attempt ${attempt}: ${error.message}`);
    }
  }
}

export function batchCases(cases: CaseRow[]): CaseRow[][] {
  const batches: CaseRow[][] = [];
  let chars = 0;
  for (const row of cases) {
    const size = casesListing([row]).length;
    const last = batches.at(-1);
    if (!last || last.length >= BATCH_CASES || chars + size > BATCH_CHARS) {
      batches.push([row]);
      chars = size;
    } else {
      last.push(row);
      chars += size;
    }
  }
  return batches;
}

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
    const cases = await prisma.testCase.findMany({
      where: { projectId },
      orderBy: { tcId: "asc" },
      select: caseSelect,
    });
    const batches = batchCases(cases);
    // The last step is the new scenarios.
    const steps = batches.length + 1;
    await progress(0, steps);

    const idByCode = new Map(doc.requirements.map((req) => [req.code, req.id]));
    const linked = (named: string[]) => {
      const known = [...new Set(named)].filter((code) => idByCode.has(code));
      return { requirementCodes: known, requirementIds: known.map((code) => idByCode.get(code)!) };
    };
    const ask = (prompt: string) =>
      askClaude({ token, signal, model: input.model, maxTokens: 32_000, system: SYSTEM, prompt });

    const result: StoredResult = { docVersion: doc.version, checked: [], items: [] };

    for (const [index, batch] of batches.entries()) {
      const byTcId = new Map(batch.map((row) => [row.tcId.toLowerCase(), row]));
      for (const found of await askForList(ask, affectedPrompt(doc, batch), "affected", affectedSchema)) {
        const row = byTcId.get(found.tcId.toLowerCase());
        // Not a case it was shown, or one it already answered for.
        if (!row) continue;
        byTcId.delete(found.tcId.toLowerCase());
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
        if (after && sameText(before, after) && found.questions.length === 0) continue;
        result.items.push({
          id: `i${result.items.length + 1}`,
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
        });
      }
      result.checked.push(...batch.map((row) => ({ tcId: row.tcId, title: row.title })));
      throwIfCancelled();
      await progress(index + 1, steps);
    }

    const [modules, pending] = await Promise.all([
      moduleOutline(projectId),
      prisma.testCaseDraft.findMany({
        where: { projectId, status: "PENDING" },
        orderBy: { createdAt: "asc" },
        select: { title: true },
      }),
    ]);
    const obsolete = new Set(result.items.filter((item) => item.action === "REMOVE").map((item) => item.testCaseId));
    const titles = [
      ...cases.filter((row) => !obsolete.has(row.id)).map((row) => `${row.tcId} | ${row.title}`),
      ...pending.map((draft) => `(draft) | ${draft.title}`),
    ]
      .join("\n")
      .slice(0, TITLES_CHARS);
    const prompt = newCasesPrompt({
      doc,
      project: doc.project.name,
      modules,
      platforms: doc.project.platforms as Platform[],
      titles,
      updated: result.items.filter((item) => item.action === "UPDATE"),
    });
    const newCaseSchema = z.unknown().transform((value, ctx) => {
      const text = draftReplySchema.safeParse(value);
      const extras = newCaseExtras.safeParse(value);
      if (!text.success || !extras.success) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "new case" });
        return z.NEVER;
      }
      return { ...text.data, ...extras.data };
    });
    for (const found of await askForList(ask, prompt, "newCases", newCaseSchema)) {
      const platforms = doc.project.platforms as Platform[];
      result.items.push({
        id: `i${result.items.length + 1}`,
        action: "ADD",
        testCaseId: null,
        tcId: null,
        place: placeOf(found.module, found.subModule),
        reason: found.reason,
        before: null,
        after: {
          title: found.title,
          preconditions: found.preconditions ?? "",
          steps: found.steps ?? "",
          expectedResult: found.expectedResult ?? "",
        },
        questions: (found.openQuestions ?? "")
          .split("\n")
          .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
          .filter(Boolean),
        ...linked(found.requirementCodes),
        draft: {
          module: found.module,
          subModule: found.subModule,
          testType: found.testType,
          priority: found.priority,
          platform: found.platform && platforms.includes(found.platform) ? found.platform : (platforms[0] ?? "WEB"),
        },
        decision: null,
      });
    }
    throwIfCancelled();
    await setResult(result as unknown as Prisma.InputJsonValue);
    await progress(steps, steps);

    const count = (action: StoredItem["action"]) => result.items.filter((item) => item.action === action).length;
    const checked = `Checked ${plural(cases.length, "test case")} against "${doc.title}"`;
    if (result.items.length === 0) return `${checked}: none is affected, and no new scenario is needed.`;
    return `${checked}: ${count("UPDATE")} to update, ${count("REMOVE")} no longer needed, ${count("ADD")} new. Review them before anything changes.`;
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
  const { id, action, testCaseId, tcId, place, reason, before, after, questions, requirementCodes, decision } = item;
  return { id, action, testCaseId, tcId, place, reason, before, after, questions, requirementCodes, decision, stale };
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
 * - ADD makes a draft in Review drafts, accepted there like any other.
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

  return prisma.$transaction(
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
      const tally: ImpactDecisionResult = { accepted: 0, skipped: 0, left: 0 };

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
            await tx.testCaseDraft.create({
              data: {
                projectId: doc.projectId,
                jobId,
                origin: "REQUIREMENTS",
                moduleName: item.draft!.module,
                subModule: item.draft!.subModule,
                title: item.after!.title,
                preconditions: item.after!.preconditions || null,
                steps: item.after!.steps || null,
                expectedResult: item.after!.expectedResult || null,
                openQuestions: addQuestions(null, item.questions.join("\n")),
                testType: item.draft!.testType,
                priority: item.draft!.priority,
                platform: item.draft!.platform,
                requirementIds,
              },
            });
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
      return tally;
    },
    // "Accept all" on a large change is a few hundred small writes.
    { timeout: 60_000 },
  );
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
