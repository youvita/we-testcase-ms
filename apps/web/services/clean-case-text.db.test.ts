import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { cleanStoredCaseText } from "./clean-case-text.service";

beforeEach(resetDatabase);

const STEPS = "1. Reload the Customers page.\n2. Log in again with vars.LOGIN_ID / vars.LOGIN_PASSWORD.";
const EXPECTED = "The customer does not reappear. The exact message is not specified (confirm with PO)";

describe("cleaning stored test case text", () => {
  it("saves the text as it is shown, moving marked questions where the case keeps them", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const own = await createTestCase(project.id, module.id, "TC-1", "Own questions");
    const linked = await createTestCase(project.id, module.id, "TC-2", "Questions on a requirement");
    const clean = await createTestCase(project.id, module.id, "TC-3", "Already clean");
    const lastWeek = new Date("2026-11-24T00:00:00Z");
    for (const { id } of [own, linked]) {
      await prisma.testCase.update({
        where: { id },
        data: { steps: STEPS, expectedResult: EXPECTED, openQuestions: "- An earlier question.", updatedAt: lastWeek },
      });
    }
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: qa.id, title: "PRD", content: "x", charCount: 1 },
    });
    const requirement = await prisma.requirement.create({
      data: { projectId: project.id, docId: doc.id, code: "F1-01", title: "Delete", openQuestions: "- Who can delete?" },
    });
    await prisma.testCaseRequirement.create({ data: { testCaseId: linked.id, requirementId: requirement.id } });
    await prisma.testCaseDraft.create({
      data: { projectId: project.id, moduleName: "Login", title: "Sign in", steps: "Enter vars.LOGIN_ID" },
    });

    // A preview changes nothing.
    const preview = await cleanStoredCaseText({ apply: false });
    expect(preview).toMatchObject({ cases: 2, casesWithQuestions: 2, drafts: 1 });
    expect(preview.examples[0]).toMatchObject({ label: "TC-1", field: "steps" });
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: own.id } })).steps).toBe(STEPS);

    await cleanStoredCaseText({ apply: true });

    const ownAfter = await prisma.testCase.findUniqueOrThrow({ where: { id: own.id } });
    expect(ownAfter).toMatchObject({
      steps: "1. Reload the Customers page.\n2. Log in again with Login ID / Login Password.",
      expectedResult: "The customer does not reappear.",
      openQuestions: "- An earlier question.\n- The exact message is not specified.",
      updatedAt: lastWeek,
    });
    // A case verifying a requirement keeps its questions there, and none of its own.
    const linkedAfter = await prisma.testCase.findUniqueOrThrow({ where: { id: linked.id } });
    expect(linkedAfter.openQuestions).toBeNull();
    const requirementAfter = await prisma.requirement.findUniqueOrThrow({ where: { id: requirement.id } });
    expect(requirementAfter.openQuestions).toContain("Who can delete?");
    expect(requirementAfter.openQuestions).toContain("The exact message is not specified.");
    expect(requirementAfter.openQuestions).toContain("An earlier question.");

    expect((await prisma.testCaseDraft.findFirstOrThrow()).steps).toBe("Enter Login ID");
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: clean.id } })).updatedAt).toEqual(clean.updatedAt);

    // Run again: nothing left to do.
    expect(await cleanStoredCaseText({ apply: false })).toMatchObject({ cases: 0, drafts: 0 });
  });
});

describe("a case the AI just wrote", () => {
  it("is saved in plain words, its marked questions moved to the open questions", async () => {
    const { cleanGenerated } = await import("./clean-case-text.service");
    expect(
      cleanGenerated({
        module: "Customers",
        title: "Sign in with vars.LOGIN_ID",
        steps: STEPS,
        expectedResult: EXPECTED,
        openQuestions: "- Who can delete?",
      }),
    ).toEqual({
      module: "Customers",
      title: "Sign in with Login ID",
      preconditions: null,
      steps: "1. Reload the Customers page.\n2. Log in again with Login ID / Login Password.",
      expectedResult: "The customer does not reappear.",
      openQuestions: "- Who can delete?\n- The exact message is not specified.",
    });
  });
});
