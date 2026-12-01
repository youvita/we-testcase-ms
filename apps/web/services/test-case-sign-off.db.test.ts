import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { testCaseQuerySchema } from "@/lib/validations";

import { reviewDrafts } from "./test-case-draft.service";
import { listTestCases } from "./test-case.service";

beforeEach(resetDatabase);

describe("test case sign-off", () => {
  it("is given to a case as it is made", async () => {
    const { project, module } = await createProject();
    const made = await createTestCase(project.id, module.id, "TC-1");
    expect(made.signedOffAt).not.toBeNull();
    expect(made.signedOffById).toBeNull();
  });

  it("is the Admin who accepted the draft", async () => {
    const { project } = await createProject();
    const admin = await createUser("ADMIN");
    const draft = await prisma.testCaseDraft.create({
      data: { projectId: project.id, moduleName: "Login", title: "Sign in with an OTP" },
    });

    const { accepted } = await reviewDrafts(project.id, admin.id, { action: "accept", ids: [draft.id] });

    const testCase = await prisma.testCase.findUniqueOrThrow({ where: { id: accepted[0]!.testCaseId } });
    expect(testCase.signedOffById).toBe(admin.id);
    expect(testCase.signedOffAt).not.toBeNull();
  });

  it("filters to signed-off cases not run yet", async () => {
    const { project, module } = await createProject();
    await createTestCase(project.id, module.id, "TC-1");
    const run = await createTestCase(project.id, module.id, "TC-2");
    const waiting = await createTestCase(project.id, module.id, "TC-3");
    await prisma.testCase.update({ where: { id: run.id }, data: { status: "PASSED" } });
    await prisma.testCase.update({ where: { id: waiting.id }, data: { signedOffAt: null } });

    const page = await listTestCases(project.id, testCaseQuerySchema.parse({ readyToTest: "yes" }));

    expect(page.items.map((item) => item.tcId)).toEqual(["TC-1"]);
  });
});
