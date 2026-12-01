import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { listRequirementDocs } from "./requirement.service";
import { getStoryboard } from "./storyboard.service";

beforeEach(resetDatabase);

const IA = `## IA

Columns: Level *, Item ID (auto), Parent ID (auto), Name *, Change Type *, Navigation Path *, Next Screen / Page / Dialog *

### Module 1: Login & Security

Row 11:
- Level *: Feature
- Item ID (auto): 1.1
- Parent ID (auto): 1
- Name *: 2FA Login
- Change Type *: New
- Navigation Path *: Login
- Next Screen / Page / Dialog *: OTP Verification

Row 12:
- Level *: Sub-feature
- Item ID (auto): 1.1.1
- Parent ID (auto): 1.1
- Name *: Verify OTP
- Change Type *: New
- Navigation Path *: Same as parent
- Next Screen / Page / Dialog *: Dashboard`;

describe("an IA document's storyboard", () => {
  it("shows its screens with each item's test cases, the Trash left out", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: qa.id, title: "IA", kind: "FRD", content: IA, charCount: IA.length },
    });
    const plain = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: qa.id, title: "Notes", kind: "FRD", content: "Plain", charCount: 5 },
    });
    const requirement = await prisma.requirement.create({
      data: { projectId: project.id, docId: doc.id, code: "1.1", title: "2FA login" },
    });
    const kept = await createTestCase(project.id, module.id, "TC-1", "Sign in with OTP");
    const trashed = await createTestCase(project.id, module.id, "TC-2", "Old");
    await prisma.testCase.update({ where: { id: kept.id }, data: { status: "FAILED" } });
    await prisma.testCase.update({ where: { id: trashed.id }, data: { deletedAt: new Date() } });
    for (const tc of [kept, trashed]) {
      await prisma.testCaseRequirement.create({ data: { testCaseId: tc.id, requirementId: requirement.id } });
    }

    const docs = await listRequirementDocs(project.id);
    expect(docs.map((d) => [d.title, d.hasStoryboard])).toEqual([
      ["IA", true],
      ["Notes", false],
    ]);

    const board = await getStoryboard(doc.id);
    expect(board.screens.map((s) => [s.name, s.itemIds])).toEqual([
      ["Login", ["1.1"]],
      ["OTP Verification", ["1.1.1"]],
      ["Dashboard", []],
    ]);
    expect(board.items.map((item) => [item.id, item.requirementId, item.testCases])).toEqual([
      ["1.1", requirement.id, [{ id: kept.id, tcId: "TC-1", title: "Sign in with OTP", status: "FAILED" }]],
      ["1.1.1", null, []],
    ]);

    await expect(getStoryboard(plain.id)).rejects.toThrow(/not filled in from the IA template/);
  });
});
