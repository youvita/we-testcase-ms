import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { testCaseQuerySchema } from "@/lib/validations";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { listRequirements, startRequirementReading, updateRequirement } from "./requirement.service";
import { createAssistantDraft, listPendingDrafts, reviewDrafts } from "./test-case-draft.service";
import {
  confirmRequirementChanges,
  createTestCase as createTestCaseByHand,
  listTestCases,
  updateTestCase,
} from "./test-case.service";

beforeEach(resetDatabase);

async function seed() {
  const { project, module, owner } = await createProject();
  const doc = await prisma.requirementDoc.create({
    data: { projectId: project.id, createdById: owner.id, kind: "PRD", title: "Billing PRD", content: "x", charCount: 1 },
  });
  const requirement = await prisma.requirement.create({
    data: { projectId: project.id, docId: doc.id, code: "FR-1", title: "Create a bill", description: "As written." },
  });
  return { project, module, owner, doc, requirement };
}

const list = (projectId: string, query: Record<string, string> = {}) =>
  listTestCases(projectId, testCaseQuerySchema.parse(query)).then((page) => page.items);

/** A pending draft written by a job of this kind, as before origins were recorded. */
async function legacyDraft(
  ctx: Awaited<ReturnType<typeof seed>>,
  title: string,
  kind: "GENERATE_TEST_CASES" | "EXPLORE_APP",
  requirementIds: string[],
) {
  const job = await prisma.aiJob.create({
    data: { projectId: ctx.project.id, kind, createdById: ctx.owner.id, input: { paths: ["/bills"] } },
  });
  return prisma.testCaseDraft.create({
    data: { projectId: ctx.project.id, moduleName: "Login", title, requirementIds, jobId: job.id },
  });
}

const caseInput = (moduleId: string, tcId: string) => ({
  moduleId,
  tcId,
  title: `Case ${tcId}`,
  testType: "FUNCTIONAL" as const,
  priority: "MEDIUM" as const,
});

describe("where a test case came from", () => {
  it("records how each case was made and by whom, and filters by both", async () => {
    const ctx = await seed();
    await prisma.requirement.update({ where: { id: ctx.requirement.id }, data: { verifiedAt: new Date() } });
    const other = await createUser("QA");

    await createTestCaseByHand(ctx.project.id, caseInput(ctx.module.id, "TC-1"), ctx.owner.id);
    await createTestCaseByHand(ctx.project.id, caseInput(ctx.module.id, "TC-2"), other.id);
    // Made before origins were recorded.
    await createTestCase(ctx.project.id, ctx.module.id, "TC-3");
    const generated = await legacyDraft(ctx, "Generated", "GENERATE_TEST_CASES", [ctx.requirement.id]);
    const explored = await legacyDraft(ctx, "Explored", "EXPLORE_APP", []);
    const asked = await createAssistantDraft(ctx.project.id, other.id, {
      moduleName: "Login",
      title: "Asked for",
      requirementIds: ["FR-1"],
    });
    const { accepted } = await reviewDrafts(ctx.project.id, ctx.owner.id, {
      action: "accept",
      ids: [generated.id, explored.id, asked.id],
    });
    const tcIdOf = (draftId: string) => accepted.find((a) => a.draftId === draftId)!.tcId;

    const sources = Object.fromEntries((await list(ctx.project.id)).map((c) => [c.tcId, c.source]));
    expect(sources).toEqual({
      "TC-1": "manual",
      "TC-2": "manual",
      "TC-3": "earlier",
      [tcIdOf(generated.id)]: "requirements",
      [tcIdOf(explored.id)]: "explore",
      [tcIdOf(asked.id)]: "assistant",
    });
    expect((await list(ctx.project.id, { source: "assistant" })).map((c) => c.tcId)).toEqual([tcIdOf(asked.id)]);
    expect((await list(ctx.project.id, { source: "earlier" })).map((c) => c.tcId)).toEqual(["TC-3"]);
    // The person who accepted an AI draft made the case.
    expect((await list(ctx.project.id, { createdById: other.id })).map((c) => c.tcId)).toEqual(["TC-2"]);
    expect(await list(ctx.project.id, { createdById: ctx.owner.id })).toHaveLength(4);

    // Ask AI's draft was linked to the requirement it cited by code.
    const askedCase = await prisma.testCase.findUniqueOrThrow({
      where: { id: accepted.find((a) => a.draftId === asked.id)!.testCaseId },
      select: { requirements: { select: { requirementId: true } } },
    });
    expect(askedCase.requirements).toEqual([{ requirementId: ctx.requirement.id }]);
  });

  it("puts Ask AI's test cases in Review drafts, named for who asked, not straight in the list", async () => {
    const ctx = await seed();
    await createAssistantDraft(ctx.project.id, ctx.owner.id, {
      moduleName: "Login",
      title: "Asked for",
      // Another project's id, or a made-up one, is dropped.
      requirementIds: ["nope"],
    });
    expect(await list(ctx.project.id)).toEqual([]);
    const [draft] = await listPendingDrafts(ctx.project.id);
    expect(draft!.requirements).toEqual([]);
    expect(draft!.source).toMatchObject({ kind: "assistant", runId: null, detail: `Ask AI, for ${ctx.owner.name}` });
  });

  it("labels pending drafts with the run that wrote them", async () => {
    const ctx = await seed();
    const job = await prisma.aiJob.create({
      data: { projectId: ctx.project.id, kind: "EXPLORE_APP", createdById: ctx.owner.id, input: { paths: ["/bills", "/customers"] } },
    });
    await prisma.testCaseDraft.create({
      data: { projectId: ctx.project.id, moduleName: "Bills", title: "Explored", jobId: job.id, requirementIds: [] },
    });
    await prisma.testCaseDraft.create({
      data: { projectId: ctx.project.id, moduleName: "Bills", title: "Generated", requirementIds: [ctx.requirement.id] },
    });

    const drafts = await listPendingDrafts(ctx.project.id);
    expect(drafts.find((d) => d.title === "Explored")!.source).toMatchObject({
      kind: "explore",
      runId: job.id,
      detail: "/bills, /customers",
    });
    expect(drafts.find((d) => d.title === "Generated")!.source).toMatchObject({
      kind: "requirements",
      runId: null,
      detail: "Billing PRD",
    });
  });
});

describe("a requirement changing under its test cases", () => {
  async function linked() {
    const ctx = await seed();
    const testCase = await createTestCase(ctx.project.id, ctx.module.id, "TC-1");
    await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: ctx.requirement.id } });
    return { ...ctx, testCase };
  }
  const flagged = async (projectId: string) =>
    (await list(projectId, { requirementChanged: "yes" })).map((c) => c.tcId);

  it("flags the case when the text is edited, not when only its notes are", async () => {
    const ctx = await linked();
    await updateRequirement(ctx.requirement.id, {
      code: "FR-1",
      title: "Create a bill",
      description: "As written.",
      openQuestions: "- Who can do it?",
    });
    expect(await flagged(ctx.project.id)).toEqual([]);

    await updateRequirement(ctx.requirement.id, { code: "FR-1", title: "Create a bill", description: "With a due date." });
    expect(await flagged(ctx.project.id)).toEqual(["TC-1"]);
    expect((await list(ctx.project.id))[0]!.requirementChanged).toBe(true);
  });

  it("flags the case when a new document version changes the requirement", async () => {
    const ctx = await linked();
    await prisma.requirementDoc.update({ where: { id: ctx.doc.id }, data: { version: 2 } });
    const reading = await startRequirementReading(ctx.doc.id);
    await reading.save({ code: "FR-1", title: "Create a bill", description: "With a due date." }, 0);
    await reading.finish();
    expect(await flagged(ctx.project.id)).toEqual(["TC-1"]);
  });

  it("does not flag when a new version leaves the requirement as it was", async () => {
    const ctx = await linked();
    await prisma.requirementDoc.update({ where: { id: ctx.doc.id }, data: { version: 2 } });
    const reading = await startRequirementReading(ctx.doc.id);
    await reading.save({ code: "FR-1", title: "Create a bill", description: "As written." }, 0);
    await reading.finish();
    expect(await flagged(ctx.project.id)).toEqual([]);
  });

  it("clears when QA confirms the case still holds", async () => {
    const ctx = await linked();
    await updateRequirement(ctx.requirement.id, { code: "FR-1", title: "Create a bill", description: "Changed." });
    expect(await confirmRequirementChanges(ctx.testCase.id)).toEqual({ cleared: 1 });
    expect(await flagged(ctx.project.id)).toEqual([]);
  });

  it("tells the requirements list which of its cases still need checking", async () => {
    const ctx = await linked();
    const needsCheck = async () => (await listRequirements(ctx.project.id))[0]!.testCases.map((tc) => tc.needsCheck);
    expect(await needsCheck()).toEqual([false]);
    await updateRequirement(ctx.requirement.id, { code: "FR-1", title: "Create a bill", description: "Changed." });
    expect(await needsCheck()).toEqual([true]);
    await confirmRequirementChanges(ctx.testCase.id);
    expect(await needsCheck()).toEqual([false]);
  });

  it("clears when the case is edited", async () => {
    const ctx = await linked();
    await updateRequirement(ctx.requirement.id, { code: "FR-1", title: "Create a bill", description: "Changed." });
    await updateTestCase(ctx.testCase.id, {
      moduleId: ctx.module.id,
      tcId: "TC-1",
      title: "Create a bill with a due date",
      testType: "FUNCTIONAL",
      priority: "MEDIUM",
    });
    expect(await flagged(ctx.project.id)).toEqual([]);
  });
});
