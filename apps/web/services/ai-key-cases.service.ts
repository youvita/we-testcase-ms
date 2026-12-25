import { z } from "zod";

import { badRequest, conflict, notFound } from "@/lib/api";
import { askClaude } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import {
  CASE_POLARITIES,
  keyCaseSaveSchema,
  keyCaseSuggestSchema,
  type AiJobDto,
  type CasePolarity,
  type KeyCaseSaveInput,
  type KeyCaseSaveResult,
  type KeyCaseStateDto,
  type KeyCaseSuggestInput,
  type KeyCaseSuggestionDto,
} from "@wetestcase/dto";

import { defineJob, enqueueJob, listJobs } from "./ai-job.service";
import { parseItems } from "./ai-requirements.service";
import { setCaseLabels } from "./test-case.service";

/**
 * "Suggest key cases": a project with hundreds of cases needs a small set to
 * run every day. The AI labels each case positive or negative and suggests
 * the few that matter most in each area; QA reviews them, and only what they
 * keep is saved. It only ever adds: a label or a star a person gave stays.
 */

/** Cases per AI call. An area larger than this is asked about in parts. */
const BATCH = 60;
/** Key cases are at most this share of the cases, or everything becomes key. */
const KEY_SHARE = 0.12;
/** Of a case's steps and expected result, shown to the AI. */
const TEXT_CHARS = 250;

const KIND = "SUGGEST_KEY_CASES";

function loadCases(projectId: string) {
  return prisma.testCase.findMany({
    where: { projectId },
    orderBy: { tcId: "asc" },
    select: {
      id: true,
      tcId: true,
      title: true,
      priority: true,
      polarity: true,
      isKey: true,
      steps: true,
      expectedResult: true,
      module: { select: { name: true, folder: { select: { name: true } } } },
    },
  });
}

type CaseRow = Awaited<ReturnType<typeof loadCases>>[number];

/** The area a case is weighed in: its folder, or its module when in none. */
const areaOf = (row: CaseRow) => row.module.folder?.name ?? row.module.name;
const placeOf = (row: CaseRow) =>
  row.module.folder ? `${row.module.folder.name} › ${row.module.name}` : row.module.name;

/** How many key cases this many cases may have: a positive and a negative at least. */
export const keyLimit = (cases: number) => Math.min(cases, Math.max(2, Math.ceil(cases * KEY_SHARE)));

/** Whole areas together up to BATCH cases, so each is weighed against its own. */
export function batchByArea<T>(cases: T[], area: (row: T) => string): T[][] {
  const areas = new Map<string, T[]>();
  for (const row of cases) areas.set(area(row), [...(areas.get(area(row)) ?? []), row]);
  const batches: T[][] = [];
  let current: T[] = [];
  const flush = () => {
    if (current.length) batches.push(current);
    current = [];
  };
  for (const rows of areas.values()) {
    if (current.length + rows.length > BATCH) flush();
    if (rows.length <= BATCH) current.push(...rows);
    else for (let at = 0; at < rows.length; at += BATCH) batches.push(rows.slice(at, at + BATCH));
  }
  flush();
  return batches;
}

export async function startKeyCaseSuggestion(
  projectId: string,
  user: SessionUser,
  input: KeyCaseSuggestInput,
): Promise<AiJobDto> {
  const options = keyCaseSuggestSchema.parse(input);
  const [cases, busy] = await Promise.all([
    prisma.testCase.count({ where: { projectId } }),
    prisma.aiJob.findFirst({
      where: { projectId, kind: KIND, status: { in: ["QUEUED", "RUNNING"] } },
      select: { id: true },
    }),
  ]);
  if (cases === 0) throw badRequest("This project has no test cases yet.");
  if (busy) throw conflict("Key cases are already being suggested.");
  return enqueueJob({ projectId, kind: KIND, userId: user.id, input: options });
}

const SYSTEM = `You are a senior QA lead choosing the small set of test cases a team runs every day, out of a project's full list.
You are strict: a key case is one whose failure would stop users or cost money, data or trust. Most cases are not key. You answer with JSON only.`;

const clip = (text: string | null) => {
  const flat = (text ?? "").replace(/\s*\n\s*/g, " / ").trim();
  return flat.length > TEXT_CHARS ? `${flat.slice(0, TEXT_CHARS)}…` : flat;
};

function suggestPrompt(cases: CaseRow[], limit: number) {
  const listing = cases
    .map((row) =>
      [
        `${row.tcId} | ${row.title}${row.isKey ? " | ALREADY KEY" : ""}`,
        `  in: ${placeOf(row)} · priority ${row.priority}`,
        row.steps && `  steps: ${clip(row.steps)}`,
        row.expectedResult && `  expected: ${clip(row.expectedResult)}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
  return `The test cases (TC ID | Title):
<cases>
${listing}
</cases>

1. labels: for every test case, its polarity.
- POSITIVE: the user or system does something allowed, and it works. "Sign in with a valid password succeeds", "Create a customer".
- NEGATIVE: something wrong, missing or not allowed is tried, and it is refused or handled. "Sign in with a wrong password shows an error", "A user without the permission cannot approve".
Judge by what the case checks, not by its words or priority.

2. keyCases: ${
    limit > 0
      ? `at most ${limit}, the most important first. Fewer is better than filling the number.
- For each important feature: the main positive case, where its core action works from start to end, and the negative case whose failure would cost most (money, permissions, data).
- Prefer core actions such as signing in, creating, approving, paying and posting over display, layout, sorting, filtering and rare edge cases.
- Not two that check nearly the same thing, and none marked ALREADY KEY.
- reason: one short line on what breaks for the business if it fails, in the language of the case.`
      : "an empty list: there are enough already."
  }

Use only the TC IDs above. Answer with JSON only:
{"labels":[{"tcId":"","polarity":"POSITIVE"}],"keyCases":[{"tcId":"","reason":""}]}`;
}

const tcIdSchema = z.union([z.string(), z.number()]).transform((value) => String(value).trim());
const labelSchema = z.object({ tcId: tcIdSchema, polarity: z.enum(CASE_POLARITIES) });
const keySchema = z.object({
  tcId: tcIdSchema,
  reason: z
    .string()
    .nullish()
    .transform((value) => (value ?? "").trim().slice(0, 500)),
});

/** What the job leaves in its result, as it goes. */
type KeyJobResult = {
  labels: { testCaseId: string; polarity: CasePolarity }[];
  keys: { testCaseId: string; reason: string }[];
  /** QA saved what they kept: nothing of it is left to review. */
  reviewed?: boolean;
};

// Started over after a restart, from the cases as they are then.
defineJob(KIND, async (job) => {
  const input = keyCaseSuggestSchema.parse(job.input ?? {});
  const projectId = job.projectId;

  return async ({ token, progress, setResult, throwIfCancelled, signal }) => {
    const cases = await loadCases(projectId);
    // Nothing to ask where every case is labelled and enough are key.
    const batches = batchByArea(cases, areaOf)
      .map((rows) => ({ rows, limit: Math.max(0, keyLimit(rows.length) - rows.filter((row) => row.isKey).length) }))
      .filter(({ rows, limit }) => limit > 0 || rows.some((row) => !row.polarity));
    await progress(0, batches.length);

    const result: KeyJobResult = { labels: [], keys: [] };
    for (const [index, { rows, limit }] of batches.entries()) {
      const reply = await askClaude({
        token,
        signal,
        model: input.model,
        maxTokens: 16_000,
        system: SYSTEM,
        prompt: suggestPrompt(rows, limit),
      });
      const byTcId = new Map(rows.map((row) => [row.tcId, row]));
      const labelled = new Set<string>();
      for (const label of parseItems(reply, "labels", labelSchema)) {
        const row = byTcId.get(label.tcId);
        if (!row || row.polarity || labelled.has(row.id)) continue;
        labelled.add(row.id);
        result.labels.push({ testCaseId: row.id, polarity: label.polarity });
      }
      const picked = new Set<string>();
      for (const key of limit > 0 ? parseItems(reply, "keyCases", keySchema) : []) {
        const row = byTcId.get(key.tcId);
        if (!row || row.isKey || picked.has(row.id) || picked.size >= limit) continue;
        picked.add(row.id);
        result.keys.push({ testCaseId: row.id, reason: key.reason });
      }
      throwIfCancelled();
      await setResult(result);
      await progress(index + 1, batches.length);
    }

    const { keys, labels } = result;
    return `Suggested ${keys.length} key case${keys.length === 1 ? "" : "s"} of ${cases.length} and labelled ${labels.length}. Review them under Test Cases › Suggest key cases.`;
  };
});

/**
 * Where the project stands, and the latest job's suggestions still to review.
 * One for a case labelled or starred meanwhile, or gone, is left out.
 */
export async function getKeyCaseState(projectId: string): Promise<KeyCaseStateDto> {
  const [cases, [job]] = await Promise.all([
    loadCases(projectId),
    listJobs(projectId, { kinds: [KIND], limit: 1 }),
  ]);
  const result = (job?.result ?? null) as KeyJobResult | null;
  const open = result && !result.reviewed ? result : null;
  const labels = new Map(open?.labels.map((label) => [label.testCaseId, label.polarity]));
  const keys = new Map(open?.keys.map((key) => [key.testCaseId, key.reason]));

  const suggestions = cases.flatMap((row): KeyCaseSuggestionDto[] => {
    const polarity = row.polarity ? null : (labels.get(row.id) ?? null);
    const key = !row.isKey && keys.has(row.id);
    if (!polarity && !key) return [];
    return [
      {
        testCaseId: row.id,
        tcId: row.tcId,
        title: row.title,
        place: placeOf(row),
        polarity,
        shownPolarity: row.polarity ?? polarity,
        key,
        reason: key ? (keys.get(row.id) ?? "") : "",
      },
    ];
  });

  return {
    total: cases.length,
    keyCount: cases.filter((row) => row.isKey).length,
    unlabelled: cases.filter((row) => !row.polarity).length,
    // The suggestions are read above; the job's own copy would double the answer.
    job: job ? { ...job, result: null } : null,
    suggestions,
  };
}

/** Save what QA kept, and close that job's review. A label given meanwhile stands. */
export async function saveKeyCases(projectId: string, input: KeyCaseSaveInput): Promise<KeyCaseSaveResult> {
  const { jobId, keyIds, positiveIds, negativeIds } = keyCaseSaveSchema.parse(input);
  const job = await prisma.aiJob.findFirst({
    where: { id: jobId, projectId, kind: KIND },
    select: { status: true, result: true },
  });
  if (!job?.result) throw notFound("Suggestions");
  if (job.status === "QUEUED" || job.status === "RUNNING") throw conflict("Wait for the AI to finish, or stop it first.");
  const result = job.result as KeyJobResult;
  if (result.reviewed) throw conflict("These suggestions were already reviewed.");

  // Only cases this job was about: anything else goes through the list's own labels.
  const suggested = new Set([...result.labels, ...result.keys].map((item) => item.testCaseId));
  const known = (ids: string[]) => ids.filter((id) => suggested.has(id));
  const unlabelled = new Set(
    (
      await prisma.testCase.findMany({
        where: { projectId, polarity: null, id: { in: known([...positiveIds, ...negativeIds]) } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  const label = async (ids: string[], polarity: CasePolarity) => {
    const open = known(ids).filter((id) => unlabelled.has(id));
    return open.length ? (await setCaseLabels(projectId, { ids: open, polarity })).updated : 0;
  };
  const labelled = (await label(positiveIds, "POSITIVE")) + (await label(negativeIds, "NEGATIVE"));
  const keys = known(keyIds);
  const alive = keys.length ? await prisma.testCase.count({ where: { projectId, id: { in: keys } } }) : 0;
  if (alive > 0) await setCaseLabels(projectId, { ids: keys, isKey: true });

  await prisma.aiJob.update({ where: { id: jobId }, data: { result: { ...result, reviewed: true } } });
  return { key: alive, labelled };
}
