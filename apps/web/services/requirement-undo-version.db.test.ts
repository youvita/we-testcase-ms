import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import {
  addRequirementDocVersion,
  listRequirements,
  reviewRequirement,
  startRequirementReading,
  undoLatestDocVersion,
} from "./requirement.service";

beforeEach(resetDatabase);

async function readAs(docId: string, items: { code: string; title: string; description?: string }[]) {
  const reading = await startRequirementReading(docId);
  for (const [position, item] of items.entries()) await reading.save(item, position);
  await reading.finish();
}

/** v1 read and verified, one case linked to 1.1; then v2 uploaded and read. */
async function seed() {
  const { project, module, owner } = await createProject();
  const doc = await prisma.requirementDoc.create({
    data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "IA", content: "v1", charCount: 2 },
  });
  await readAs(doc.id, [
    { code: "1.1", title: "Sign in", description: "Password" },
    { code: "1.2", title: "Sign out" },
    { code: "1.3", title: "Reset password" },
  ]);
  await prisma.requirement.updateMany({ where: { docId: doc.id }, data: { verifiedAt: new Date() } });
  const testCase = await createTestCase(project.id, module.id, "TC-1");
  const signIn = await prisma.requirement.findFirstOrThrow({ where: { docId: doc.id, code: "1.1" } });
  await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: signIn.id } });

  await addRequirementDocVersion(doc.id, owner.id, { fileName: "v2.xlsx", content: "v2" });
  await readAs(doc.id, [
    { code: "1.1", title: "Sign in", description: "Password and OTP" },
    { code: "1.2", title: "Sign out" },
    { code: "2.1", title: "Create bill" },
  ]);
  return { project, doc, testCase, owner };
}

describe("undoing a document's latest version", () => {
  it("puts back the earlier text and the requirements as they were", async () => {
    const ctx = await seed();
    const reset = await prisma.requirement.findFirstOrThrow({ where: { docId: ctx.doc.id, code: "1.3" } });
    await reviewRequirement(reset.id, "remove");

    expect(await undoLatestDocVersion(ctx.doc.id)).toEqual({ version: 1 });

    const doc = await prisma.requirementDoc.findUniqueOrThrow({ where: { id: ctx.doc.id } });
    expect([doc.version, doc.content, doc.fileName]).toEqual([1, "v1", null]);
    expect(await prisma.requirementDocVersion.count({ where: { docId: ctx.doc.id } })).toBe(0);

    const rows = await listRequirements(ctx.project.id);
    expect(rows.map((r) => [r.code, r.description, r.status, r.change])).toEqual([
      ["1.1", "Password", "ACTIVE", null],
      ["1.2", null, "ACTIVE", null],
      ["1.3", null, "ACTIVE", null],
    ]);
    // Its test case stays linked, no longer flagged.
    expect(rows[0]!.testCases.map((tc) => [tc.tcId, tc.needsCheck])).toEqual([["TC-1", false]]);
    // Unchanged ones keep the PO's verification; the changed one needs it again.
    expect(rows.map((r) => r.verifiedAt !== null)).toEqual([false, true, true]);
  });

  it("gives back codes that swapped between requirements", async () => {
    const { project, owner } = await createProject();
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "IA", content: "v1", charCount: 2 },
    });
    await readAs(doc.id, [
      { code: "1.1", title: "Sign in" },
      { code: "1.2", title: "Sign out" },
    ]);
    await addRequirementDocVersion(doc.id, owner.id, { fileName: null, content: "v2" });
    await readAs(doc.id, [
      { code: "1.2", title: "Sign in" },
      { code: "1.1", title: "Sign out" },
    ]);
    await undoLatestDocVersion(doc.id);
    expect((await listRequirements(project.id)).map((r) => [r.code, r.title]).sort()).toEqual([
      ["1.1", "Sign in"],
      ["1.2", "Sign out"],
    ]);
  });

  it("refuses with no earlier version", async () => {
    const { project, owner } = await createProject();
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "IA", content: "v1", charCount: 2 },
    });
    await expect(undoLatestDocVersion(doc.id)).rejects.toThrow("no earlier version");
  });
});
