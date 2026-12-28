import type { TestCaseOrigin } from "@prisma/client";

import { includingTrash, prisma, type Tx } from "@/lib/prisma";
import { badRequest, notFound } from "@/lib/api";
import { compareDrafts } from "@/utils/draft-order";
import { iaPlacement } from "@/utils/ia-placement";
import { splitOpenQuestions } from "@/utils/open-questions";
import {
  defaultTcIdPrefix,
  normalizeTcIdPrefix,
  type DraftReviewInput,
  type DraftSource,
  type NewTestCaseDraftInput,
  type DraftReviewResult,
  type TestCaseDraftDto,
  type TestCaseDraftInput,
} from "@wetestcase/dto";

import { addRequirementQuestions } from "./case-questions.service";
import { currentIaItems } from "./ia.service";
import { folderIdNamed } from "./module-folder.service";
import { copyDraftQuestionsToCase } from "./clarification.service";
import { resolveProjectPlatform } from "./project.service";

/**
 * AI-written test cases waiting for review.
 *
 * Accepting one is the only way AI output becomes a TestCase, so a person
 * always stands between the model and the test plan.
 */

export async function listPendingDrafts(
  projectId: string,
): Promise<TestCaseDraftDto[]> {
  const drafts = await prisma.testCaseDraft.findMany({
    where: { projectId, status: "PENDING" },
    orderBy: [
      { moduleName: "asc" },
      { subModule: { sort: "asc", nulls: "first" } },
      { createdAt: "asc" },
    ],
    include: {
      job: { select: { id: true, kind: true, createdAt: true, input: true, doc: { select: { title: true } } } },
      createdBy: { select: { name: true } },
    },
  });

  const requirementIds = Array.from(new Set(drafts.flatMap((d) => d.requirementIds)));
  const requirements = await prisma.requirement.findMany({
    where: { id: { in: requirementIds } },
    select: { id: true, code: true, title: true, verifiedAt: true, doc: { select: { title: true } } },
  });
  const byId = new Map(requirements.map((req) => [req.id, req]));

  function sourceOf(draft: (typeof drafts)[number]): TestCaseDraftDto["source"] {
    const kind = draftSource(draft);
    if (kind === "assistant") {
      return {
        kind,
        runId: null,
        runAt: draft.createdAt.toISOString(),
        detail: draft.createdBy ? `Ask AI, for ${draft.createdBy.name}` : "Ask AI",
      };
    }
    const docs = [...new Set(draft.requirementIds.flatMap((id) => byId.get(id)?.doc.title ?? []))];
    const fromRequirements = kind === "requirements";
    const paths = (draft.job?.input as { paths?: unknown } | null)?.paths;
    return {
      kind,
      runId: draft.job?.id ?? null,
      runAt: (draft.job?.createdAt ?? draft.createdAt).toISOString(),
      detail: fromRequirements
        ? docs.join(", ") || draft.job?.doc?.title || "Requirements"
        : Array.isArray(paths) && paths.length
          ? paths.join(", ")
          : "Exploring the app",
    };
  }

  // Drafts written before open questions had their own field still carry
  // "(confirm with PO)" in their text; they are shown split.
  return drafts.map(splitOpenQuestions).map((draft) => ({
    id: draft.id,
    status: draft.status,
    moduleName: draft.moduleName,
    subModule: draft.subModule,
    title: draft.title,
    preconditions: draft.preconditions,
    steps: draft.steps,
    expectedResult: draft.expectedResult,
    openQuestions: draft.openQuestions,
    testType: draft.testType,
    polarity: draft.polarity,
    priority: draft.priority,
    platform: draft.platform,
    requirements: draft.requirementIds.flatMap((id) => {
      const req = byId.get(id);
      return req ? [{ id: req.id, code: req.code, title: req.title, verified: req.verifiedAt !== null }] : [];
    }),
    tcIdPrefix: draft.tcIdPrefix,
    // As accept works it out: the first requirement still there, or the module.
    defaultTcIdPrefix: defaultTcIdPrefix(
      draft.moduleName.trim() || "General",
      draft.requirementIds.map((id) => byId.get(id)?.code).find(Boolean),
    ),
    source: sourceOf(draft),
    createdAt: draft.createdAt.toISOString(),
  })).sort(compareDrafts);
}

/**
 * What wrote a draft. Drafts from before this was recorded have no origin:
 * generating (or citing a requirement) means requirements, else exploring.
 */
function draftSource(draft: {
  origin: TestCaseOrigin | null;
  requirementIds: string[];
  job: { kind: string } | null;
}): DraftSource {
  if (draft.origin === "ASSISTANT") return "assistant";
  if (draft.origin === "EXPLORE") return "explore";
  if (draft.origin === "REQUIREMENTS") return "requirements";
  return draft.job?.kind === "GENERATE_TEST_CASES" || draft.requirementIds.length > 0 ? "requirements" : "explore";
}

const ORIGIN_OF: Record<DraftSource, TestCaseOrigin> = {
  assistant: "ASSISTANT",
  explore: "EXPLORE",
  requirements: "REQUIREMENTS",
};

/**
 * A draft Ask AI wrote for this person. Like the AI's other drafts it waits in
 * Review drafts; accepting it there makes the test case.
 */
export async function createAssistantDraft(
  projectId: string,
  createdById: string,
  input: NewTestCaseDraftInput,
): Promise<{ id: string }> {
  const platform = await resolveProjectPlatform(projectId, input.platform);
  // Only this project's requirements, by id or by code (the Requirements
  // page shows Ask AI codes); anything else the model named is dropped.
  const named = input.requirementIds ?? [];
  const requirements = named.length
    ? await prisma.requirement.findMany({
        where: {
          projectId,
          OR: [{ id: { in: named } }, { code: { in: named }, status: "ACTIVE" }],
        },
        select: { id: true, code: true },
      })
    : [];
  // Two documents can each have an FR-01: which one a code means is not ours to guess.
  const byId = new Set(named);
  const byCode = requirements.filter((req) => !byId.has(req.id));
  const unclear = byCode.find((req) => byCode.some((other) => other !== req && other.code === req.code));
  if (unclear) {
    throw badRequest(
      `"${unclear.code}" is in more than one document. Ask again, and say which document's requirement it is for.`,
    );
  }
  return prisma.testCaseDraft.create({
    data: {
      projectId,
      origin: "ASSISTANT",
      createdById,
      moduleName: input.moduleName.trim(),
      subModule: input.subModule ?? null,
      title: input.title.trim(),
      preconditions: input.preconditions ?? null,
      steps: input.steps ?? null,
      expectedResult: input.expectedResult ?? null,
      openQuestions: input.openQuestions ?? null,
      testType: input.testType ?? "FUNCTIONAL",
      polarity: input.polarity ?? null,
      priority: input.priority ?? "MEDIUM",
      platform,
      requirementIds: [...new Set(requirements.map((req) => req.id))],
      tcIdPrefix: normalizeTcIdPrefix(input.tcIdPrefix),
    },
    select: { id: true },
  });
}

export async function updateDraft(draftId: string, input: TestCaseDraftInput) {
  const draft = await prisma.testCaseDraft.findUnique({
    where: { id: draftId },
    select: { status: true, projectId: true },
  });
  if (!draft) throw notFound("Draft");
  if (draft.status !== "PENDING") {
    throw badRequest("This draft has already been reviewed.");
  }

  const platform = await resolveProjectPlatform(draft.projectId, input.platform);

  await prisma.testCaseDraft.update({
    where: { id: draftId },
    data: {
      moduleName: input.moduleName.trim(),
      subModule: input.subModule ?? null,
      title: input.title.trim(),
      preconditions: input.preconditions ?? null,
      steps: input.steps ?? null,
      expectedResult: input.expectedResult ?? null,
      openQuestions: input.openQuestions ?? null,
      testType: input.testType ?? "FUNCTIONAL",
      priority: input.priority ?? "MEDIUM",
      platform,
      // Left out: kept as it is.
      ...(input.polarity !== undefined ? { polarity: input.polarity } : {}),
      ...(input.tcIdPrefix !== undefined ? { tcIdPrefix: normalizeTcIdPrefix(input.tcIdPrefix) } : {}),
    },
  });
}

/** One TC ID prefix for these drafts — blank puts them back on the default. */
export async function setDraftsPrefix(projectId: string, ids: string[], prefix: string | null | undefined) {
  const { count } = await prisma.testCaseDraft.updateMany({
    where: { projectId, id: { in: ids }, status: "PENDING" },
    data: { tcIdPrefix: normalizeTcIdPrefix(prefix) },
  });
  return { updated: count };
}

/**
 * One module for these drafts — renaming a module's group before accepting.
 * Accepting files each case under its module, created if new.
 */
export async function setDraftsModule(projectId: string, ids: string[], moduleName: string) {
  const { count } = await prisma.testCaseDraft.updateMany({
    where: { projectId, id: { in: ids }, status: "PENDING" },
    data: { moduleName: moduleName.trim() },
  });
  return { updated: count };
}

// Shared with the review screen, which shows the IDs drafts will get.
export { tcIdStem } from "@wetestcase/dto";

/**
 * The next free "TC-<stem>-NN" in the project.
 *
 * `reserved` holds ids handed out earlier in the same review, which are not
 * in the database yet when several drafts share a requirement.
 */
async function allocateTcId(
  tx: Tx,
  projectId: string,
  stem: string,
  reserved: Set<string>,
): Promise<string> {
  const prefix = `TC-${stem}-`;
  // Cases in the Trash keep their IDs, so a new case never takes one.
  const taken = await tx.testCase.findMany({
    where: { projectId, tcId: { startsWith: prefix, mode: "insensitive" }, ...includingTrash },
    select: { tcId: true },
  });
  // Lower-cased: TC IDs are unique regardless of case.
  const used = new Set(
    [...taken.map((row) => row.tcId), ...reserved].map((id) => id.toLowerCase()),
  );
  for (let n = 1; ; n += 1) {
    const candidate = `${prefix}${String(n).padStart(2, "0")}`;
    if (!used.has(candidate.toLowerCase())) {
      reserved.add(candidate);
      return candidate;
    }
  }
}

export async function reviewDrafts(
  projectId: string,
  reviewerId: string,
  input: DraftReviewInput,
): Promise<DraftReviewResult> {
  const drafts = await prisma.testCaseDraft.findMany({
    where: { projectId, id: { in: input.ids }, status: "PENDING" },
    orderBy: { createdAt: "asc" },
    include: { job: { select: { kind: true } } },
  });
  const skipped = input.ids.length - drafts.length;

  if (input.action === "reject") {
    const ids = drafts.map((d) => d.id);
    const [{ count }] = await prisma.$transaction([
      prisma.testCaseDraft.updateMany({
        where: { id: { in: ids }, status: "PENDING" },
        data: { status: "REJECTED", reviewedAt: new Date(), reviewedById: reviewerId },
      }),
      // Questions about a rejected draft have nowhere left to open.
      prisma.notification.updateMany({
        where: { question: { draftId: { in: ids } }, readAt: null },
        data: { readAt: new Date() },
      }),
    ]);
    return { accepted: [], rejected: count, skipped };
  }

  // A platform removed from the project since the draft was written would
  // leave a case the project's own filters cannot show.
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { platforms: true },
  });
  const offPlatform = drafts.filter((d) => !project.platforms.includes(d.platform));
  if (offPlatform.length > 0) {
    throw badRequest(
      `${offPlatform.length} selected draft${offPlatform.length === 1 ? " is" : "s are"} for a platform this project no longer has. Edit ${offPlatform.length === 1 ? "it" : "them"} first.`,
    );
  }

  // A case is only as right as its requirement: until the PO has verified
  // every requirement a draft is for, it stays a draft.
  const waiting = await prisma.requirement.findMany({
    where: { projectId, id: { in: drafts.flatMap((d) => d.requirementIds) }, verifiedAt: null },
    select: { code: true },
    orderBy: { code: "asc" },
  });
  if (waiting.length > 0) {
    const codes = waiting.map((req) => req.code);
    throw badRequest(
      `Waiting for the PO to verify ${codes.slice(0, 5).join(", ")}${codes.length > 5 ? ` and ${codes.length - 5} more` : ""}. Drafts for a requirement become test cases once it is verified.`,
    );
  }

  // One transaction: a review either adds all its cases or none, so a failure
  // halfway never leaves half the drafts accepted and the rest unexplained.
  const accepted = await prisma.$transaction(
    async (tx) => {
      const reserved = new Set<string>();
      const moduleIds = new Map<string, string>();
      const results: DraftReviewResult["accepted"] = [];

      const requirements = await tx.requirement.findMany({
        where: { projectId, id: { in: drafts.flatMap((d) => d.requirementIds) } },
        select: { id: true, code: true, doc: { select: { iaManaged: true } } },
      });
      const codeById = new Map(requirements.map((req) => [req.id, req.code]));
      const iaCodes = new Set(requirements.filter((req) => req.doc.iaManaged).map((req) => req.code));
      let ia: Awaited<ReturnType<typeof currentIaItems>> | undefined;
      /** A new module for an IA requirement goes in its IA module's folder. */
      const iaFolderId = async (code: string | undefined) => {
        if (!code || !iaCodes.has(code)) return null;
        ia ??= await currentIaItems(projectId);
        const folder = iaPlacement(ia, code)?.folder;
        return folder ? folderIdNamed(tx, projectId, folder) : null;
      };

      /** The same for a draft numbered by an IA item it is not linked to (ai-impact.service.ts). */
      const iaFolderOf = async (moduleName: string, code: string | null) => {
        if (!code) return null;
        ia ??= await currentIaItems(projectId);
        const placed = iaPlacement(ia, code);
        return placed?.folder && placed.module === moduleName ? folderIdNamed(tx, projectId, placed.folder) : null;
      };

      for (const draft of drafts) {
        const moduleName = draft.moduleName.trim() || "General";
        let moduleId = moduleIds.get(moduleName);
        if (!moduleId) {
          const found =
            (await tx.module.findUnique({
              where: { projectId_name: { projectId, name: moduleName } },
              select: { id: true },
            })) ??
            (await tx.module.create({
              data: {
                projectId,
                name: moduleName,
                position: await tx.module.count({ where: { projectId } }),
                folderId:
                  (await iaFolderId(
                    draft.requirementIds.map((id) => codeById.get(id)).find((code) => code !== undefined),
                  )) ?? (await iaFolderOf(moduleName, draft.tcIdPrefix)),
              },
              select: { id: true },
            }));
          moduleId = found.id;
          moduleIds.set(moduleName, moduleId);
        }

        // Requirements deleted since the draft was written are dropped.
        const linkedIds = draft.requirementIds.filter((id) => codeById.has(id));
        const firstCode = linkedIds[0] ? codeById.get(linkedIds[0]) : undefined;
        const tcId = await allocateTcId(
          tx,
          projectId,
          draft.tcIdPrefix ?? defaultTcIdPrefix(moduleName, firstCode),
          reserved,
        );

        // As the reviewer saw it: an older draft's markers split out.
        const text = splitOpenQuestions(draft);
        const testCase = await tx.testCase.create({
          data: {
            projectId,
            moduleId,
            subModule: draft.subModule,
            tcId,
            title: draft.title,
            preconditions: text.preconditions,
            steps: text.steps,
            expectedResult: text.expectedResult,
            // A case verifying requirements keeps its questions on them.
            openQuestions: linkedIds.length ? null : text.openQuestions,
            testType: draft.testType,
            polarity: draft.polarity,
            priority: draft.priority,
            platform: draft.platform,
            site: draft.site,
            // Accepting is the QA Lead's sign-off.
            signedOffAt: new Date(),
            signedOffById: reviewerId,
            // The AI wrote it; the person accepting it made it a test case.
            origin: ORIGIN_OF[draftSource(draft)],
            createdById: reviewerId,
            requirements: {
              create: linkedIds.map((requirementId) => ({ requirementId })),
            },
          },
          select: { id: true },
        });

        await tx.testCaseDraft.update({
          where: { id: draft.id },
          data: {
            status: "ACCEPTED",
            reviewedAt: new Date(),
            reviewedById: reviewerId,
            testCaseId: testCase.id,
          },
        });
        if (linkedIds[0]) await addRequirementQuestions(tx, linkedIds[0], text.openQuestions);
        await copyDraftQuestionsToCase(tx, draft.id, testCase.id);
        results.push({ draftId: draft.id, testCaseId: testCase.id, tcId });
      }
      return results;
    },
    // Two hundred drafts is a few hundred small writes.
    { timeout: 60_000 },
  );

  return { accepted, rejected: 0, skipped };
}
