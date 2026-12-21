import { z } from "zod";

import { badRequest, conflict, notFound } from "@/lib/api";
import { askClaude } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import {
  iaLinkFindSchema,
  iaLinkSaveSchema,
  type AiJobDto,
  type IaItemDto,
  type IaLinkFindInput,
  type IaLinkMatchDto,
  type IaLinkResult,
  type IaLinkSaveInput,
  type IaLinkStateDto,
} from "@wetestcase/dto";
import { compareCodes } from "@/utils/ia-tree";

import { defineJob, enqueueJob, listJobs } from "./ai-job.service";
import { parseItems } from "./ai-requirements.service";
import { currentIaItems } from "./ia.service";

/**
 * "Link to IA": test cases written before the project had an IA verify the
 * requirements their documents were read into, not the IA's items, so the
 * IA's coverage and "Organize by IA" do not see them. The AI reads each such
 * case and the IA and says which item it verifies; QA reviews the matches,
 * and saving one only adds the link. The case's text, TC ID, module, results,
 * script and its other links stay as they are.
 */

/** Cases per AI call: each is a few lines, and the reply one line per case. */
const BATCH = 40;
/** Of a case's steps and expected result, shown to the AI. */
const TEXT_CHARS = 400;

const KIND = "LINK_CASES_TO_IA";

/** The IA's requirements in force, by Item ID. */
async function iaRequirementsByCode(projectId: string) {
  const rows = await prisma.requirement.findMany({
    where: { projectId, status: "ACTIVE", doc: { iaManaged: true } },
    select: { id: true, code: true },
  });
  return new Map(rows.map((row) => [row.code, row.id]));
}

/** Cases that verify no IA requirement in force: the ones made before the IA. */
const unlinkedWhere = (projectId: string) => ({
  projectId,
  requirements: { none: { requirement: { status: "ACTIVE" as const, doc: { iaManaged: true } } } },
});

function loadUnlinked(projectId: string) {
  return prisma.testCase.findMany({
    where: unlinkedWhere(projectId),
    orderBy: { tcId: "asc" },
    select: {
      id: true,
      tcId: true,
      title: true,
      subModule: true,
      steps: true,
      expectedResult: true,
      module: { select: { name: true } },
      requirements: {
        select: { requirement: { select: { code: true, title: true } } },
      },
    },
  });
}

type UnlinkedCase = Awaited<ReturnType<typeof loadUnlinked>>[number];

const place = (testCase: { module: { name: string }; subModule: string | null }) =>
  testCase.subModule ? `${testCase.module.name} › ${testCase.subModule}` : testCase.module.name;

/** Each item's label ("1.2.3 OTP expiry") and the items above it. */
function itemLabels(items: IaItemDto[]) {
  const byCode = new Map(items.map((item) => [item.code, item]));
  const label = (item: IaItemDto) => (item.level === "MODULE" ? item.name : `${item.code} ${item.name}`);
  return (code: string) => {
    const item = byCode.get(code);
    if (!item) return null;
    const above: string[] = [];
    for (let up = item.parentCode ? byCode.get(item.parentCode) : undefined; up; ) {
      above.unshift(label(up));
      up = up.parentCode ? byCode.get(up.parentCode) : undefined;
    }
    return { item: label(item), path: above.length ? above.join(" › ") : null };
  };
}

export async function startIaLinking(
  projectId: string,
  user: SessionUser,
  input: IaLinkFindInput,
): Promise<AiJobDto> {
  const options = iaLinkFindSchema.parse(input);
  const [codes, unlinked, busy] = await Promise.all([
    iaRequirementsByCode(projectId),
    prisma.testCase.count({ where: unlinkedWhere(projectId) }),
    prisma.aiJob.findFirst({
      where: { projectId, kind: KIND, status: { in: ["QUEUED", "RUNNING"] } },
      select: { id: true },
    }),
  ]);
  if (codes.size === 0) throw badRequest("This project has no IA yet. Apply an IA version on Requirements first.");
  if (unlinked === 0) throw badRequest("Every test case already verifies an IA item.");
  if (busy) throw conflict("Test cases are already being matched to the IA.");
  return enqueueJob({ projectId, kind: KIND, userId: user.id, input: options });
}

const SYSTEM = `You are a senior QA lead. A product's test cases were written before its information architecture (IA) existed. You match each test case to the one IA item whose behaviour it tests, so the IA's coverage counts it.
You never guess: a case that tests nothing the IA describes gets no item. You answer with JSON only.`;

function iaListing(items: IaItemDto[], codes: Map<string, string>) {
  const labels = itemLabels(items);
  return [...items]
    .filter((item) => codes.has(item.code))
    .sort((a, b) => compareCodes(a.code, b.code))
    .map((item) => {
      const where = labels(item.code)?.path;
      return [
        `${item.code} | ${item.name}${where ? ` (in ${where})` : ""}`,
        item.navigationPath && `  path: ${item.navigationPath}`,
        item.description && `  ${item.description.replace(/\n/g, " ")}`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");
}

const clip = (text: string | null) => {
  const flat = (text ?? "").replace(/\s*\n\s*/g, " / ").trim();
  return flat.length > TEXT_CHARS ? `${flat.slice(0, TEXT_CHARS)}…` : flat;
};

function casesListing(cases: UnlinkedCase[]) {
  return cases
    .map((testCase) =>
      [
        `${testCase.tcId} | ${testCase.title}`,
        `  listed under: ${place(testCase)}`,
        testCase.requirements.length > 0 &&
          `  verifies: ${testCase.requirements.map(({ requirement }) => `${requirement.code} ${requirement.title}`).join("; ")}`,
        testCase.steps && `  steps: ${clip(testCase.steps)}`,
        testCase.expectedResult && `  expected: ${clip(testCase.expectedResult)}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

function linkPrompt(ia: string, cases: UnlinkedCase[]) {
  return `The IA (Item ID | Name):
<ia>
${ia}
</ia>

The test cases (TC ID | Title), with where they are listed and the older requirements they verify:
<cases>
${casesListing(cases)}
</cases>

For each test case, give the Item ID of the IA item whose behaviour it tests: the most specific one that fits (a sub-feature over its feature). Use only Item IDs listed in <ia>. When no item fits, give null — do not pick the closest one.
reason: one short line on why, in the language of the case.

Answer with JSON only, one entry per test case:
{"links":[{"tcId":"","code":null,"reason":""}]}`;
}

const replyLinkSchema = z.object({
  tcId: z.union([z.string(), z.number()]).transform((value) => String(value).trim()),
  code: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((value) => (value == null ? null : String(value).trim() || null)),
  reason: z
    .string()
    .nullish()
    .transform((value) => (value ?? "").trim().slice(0, 500)),
});

/** What the job leaves in its result, as it goes. */
type LinkJobResult = {
  /** Every case it has asked about so far. */
  checked: string[];
  matches: { testCaseId: string; code: string; reason: string }[];
};

// Started over after a restart, from the cases still unlinked.
defineJob(KIND, async (job) => {
  const input = iaLinkFindSchema.parse(job.input ?? {});
  const projectId = job.projectId;
  const items = await currentIaItems(projectId);
  if (items.length === 0) throw notFound("IA");

  return async ({ token, progress, setResult, throwIfCancelled, signal }) => {
    const codes = await iaRequirementsByCode(projectId);
    const cases = await loadUnlinked(projectId);
    const ia = iaListing(items, codes);
    const batches: UnlinkedCase[][] = [];
    for (let at = 0; at < cases.length; at += BATCH) batches.push(cases.slice(at, at + BATCH));
    await progress(0, batches.length);

    const result: LinkJobResult = { checked: [], matches: [] };
    for (const [index, batch] of batches.entries()) {
      const reply = await askClaude({
        token,
        signal,
        model: input.model,
        maxTokens: 16_000,
        system: SYSTEM,
        prompt: linkPrompt(ia, batch),
      });
      const byTcId = new Map(batch.map((testCase) => [testCase.tcId, testCase]));
      const seen = new Set<string>();
      for (const link of parseItems(reply, "links", replyLinkSchema)) {
        const testCase = byTcId.get(link.tcId);
        // Only Item IDs the IA has: anything else is the AI guessing.
        if (!testCase || !link.code || !codes.has(link.code) || seen.has(testCase.id)) continue;
        seen.add(testCase.id);
        result.matches.push({ testCaseId: testCase.id, code: link.code, reason: link.reason });
      }
      result.checked.push(...batch.map((testCase) => testCase.id));
      throwIfCancelled();
      await setResult(result);
      await progress(index + 1, batches.length);
    }

    const found = result.matches.length;
    return `Matched ${found} of ${cases.length} test case${cases.length === 1 ? "" : "s"} to IA items. Review them under Test Cases › Link to IA.`;
  };
});

/**
 * Where linking stands: the latest matching job and those of its matches
 * still to review. A match is dropped once its case verifies an IA item (it
 * was saved, or linked by hand) or its item left the IA.
 */
export async function getIaLinkState(projectId: string): Promise<IaLinkStateDto> {
  const [items, codes, unlinked, [job]] = await Promise.all([
    currentIaItems(projectId),
    iaRequirementsByCode(projectId),
    prisma.testCase.findMany({
      where: unlinkedWhere(projectId),
      select: { id: true, tcId: true, title: true, subModule: true, module: { select: { name: true } } },
    }),
    listJobs(projectId, { kinds: [KIND], limit: 1 }),
  ]);
  const hasIa = codes.size > 0;
  const result = (job?.result ?? null) as Partial<LinkJobResult> | null;
  const open = new Map(unlinked.map((testCase) => [testCase.id, testCase]));
  const labels = itemLabels(items);

  const matches: IaLinkMatchDto[] = [];
  const matched = new Set<string>();
  for (const match of hasIa ? (result?.matches ?? []) : []) {
    const testCase = open.get(match.testCaseId);
    const requirementId = codes.get(match.code);
    const label = labels(match.code);
    if (!testCase || !requirementId || !label) continue;
    matched.add(testCase.id);
    matches.push({
      testCaseId: testCase.id,
      tcId: testCase.tcId,
      title: testCase.title,
      place: place(testCase),
      requirementId,
      code: match.code,
      item: label.item,
      path: label.path,
      reason: match.reason,
    });
  }
  matches.sort((a, b) => compareCodes(a.code, b.code) || a.tcId.localeCompare(b.tcId, undefined, { numeric: true }));
  const unmatched = (hasIa ? (result?.checked ?? []) : [])
    .filter((id) => !matched.has(id))
    .flatMap((id) => {
      const testCase = open.get(id);
      return testCase ? [{ testCaseId: id, tcId: testCase.tcId, title: testCase.title }] : [];
    })
    .sort((a, b) => a.tcId.localeCompare(b.tcId, undefined, { numeric: true }));

  return { hasIa, unlinked: unlinked.length, job: job ?? null, matches, unmatched };
}

/**
 * Save the links QA kept. Each case must be in the project and each
 * requirement one of its IA's in force. Only adds links: nothing about the
 * case changes, and a link it already has stays as it was.
 */
export async function saveIaLinks(projectId: string, input: IaLinkSaveInput): Promise<IaLinkResult> {
  const { links } = iaLinkSaveSchema.parse(input);
  const caseIds = [...new Set(links.map((link) => link.testCaseId))];
  const requirementIds = [...new Set(links.map((link) => link.requirementId))];
  const [cases, requirements] = await Promise.all([
    prisma.testCase.count({ where: { projectId, id: { in: caseIds } } }),
    prisma.requirement.count({
      where: { projectId, id: { in: requirementIds }, status: "ACTIVE", doc: { iaManaged: true } },
    }),
  ]);
  if (cases !== caseIds.length) throw badRequest("Some of these test cases are no longer in this project.");
  if (requirements !== requirementIds.length) {
    throw badRequest("Some of these IA items are no longer in the IA. Find the matches again.");
  }
  const { count } = await prisma.testCaseRequirement.createMany({
    data: links.map((link) => ({ testCaseId: link.testCaseId, requirementId: link.requirementId })),
    skipDuplicates: true,
  });
  return { linked: count };
}
