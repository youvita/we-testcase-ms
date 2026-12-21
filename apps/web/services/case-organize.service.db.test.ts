import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import {
  applyIaOrganize,
  getCaseTree,
  planIaOrganize,
} from "./case-organize.service";
import { reviewDrafts } from "./test-case-draft.service";

beforeEach(async () => {
  await resetDatabase();
});

const item = (code: string, level: string, name: string) => ({
  code,
  parentCode: code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null,
  level,
  name,
});

/** A project with an applied IA (module 1 › features 1.1, 1.2) and its requirements. */
async function withIa() {
  const { project, module, owner } = await createProject();
  await prisma.iaVersion.create({
    data: {
      projectId: project.id,
      createdById: owner.id,
      origin: "MANUAL",
      status: "APPLIED",
      version: 1,
      items: [
        item("1", "MODULE", "Login 2FA (OTP)"),
        item("1.1", "FEATURE", "Common OTP rules"),
        item("1.1.2", "SUB_FEATURE", "OTP expiry"),
        item("1.2", "FEATURE", "Main User login"),
      ],
    },
  });
  const doc = await prisma.requirementDoc.create({
    data: {
      projectId: project.id,
      createdById: owner.id,
      kind: "FRD",
      title: "IA",
      content: "x",
      charCount: 1,
      iaManaged: true,
    },
  });
  const other = await prisma.requirementDoc.create({
    data: {
      projectId: project.id,
      createdById: owner.id,
      kind: "FRD",
      title: "FRD",
      content: "x",
      charCount: 1,
    },
  });
  const req = async (code: string, docId = doc.id) =>
    (
      await prisma.requirement.create({
        data: { docId, projectId: project.id, code, title: code },
      })
    ).id;
  return {
    project,
    module,
    owner,
    reqs: {
      r11: await req("1.1"),
      r112: await req("1.1.2"),
      r12: await req("1.2"),
      fromFrd: await req("1.2", other.id),
    },
  };
}

async function link(testCaseId: string, ...requirementIds: string[]) {
  await prisma.testCaseRequirement.createMany({
    data: requirementIds.map((requirementId) => ({
      testCaseId,
      requirementId,
    })),
  });
}

describe("organizing by the IA", () => {
  it("moves each case under its IA module and feature, and drafts with them", async () => {
    const { project, module, reqs } = await withIa();
    const a = await createTestCase(project.id, module.id, "TC-1.1.2-01");
    await link(a.id, reqs.r112);
    // Two links: its TC ID names the one that places it.
    const b = await createTestCase(project.id, module.id, "TC-1.2-01");
    await link(b.id, reqs.r11, reqs.r12);
    // Linked only to a requirement read from another document: stays.
    const c = await createTestCase(project.id, module.id, "TC-FR-1");
    await link(c.id, reqs.fromFrd);
    // Already in place: not a move.
    const ia = await prisma.module.create({
      data: { projectId: project.id, name: "1.1 Common OTP rules" },
    });
    const d = await prisma.testCase.create({
      data: {
        projectId: project.id,
        moduleId: ia.id,
        tcId: "TC-1.1-01",
        title: "d",
        subModule: null,
      },
    });
    await link(d.id, reqs.r11);
    await prisma.testCaseDraft.create({
      data: {
        projectId: project.id,
        moduleName: "Whatever",
        subModule: "Code entry",
        title: "x",
        requirementIds: [reqs.r12],
      },
    });

    const plan = await planIaOrganize(project.id);
    expect(plan.hasIa).toBe(true);
    expect(plan.unplaced).toBe(1);
    expect(plan.drafts).toBe(1);
    const folder = "Login 2FA (OTP)";
    expect(plan.moves.map((move) => [move.tcId, move.to])).toEqual([
      [
        "TC-1.1.2-01",
        { folder, module: "1.1 Common OTP rules", subModule: "1.1.2 OTP expiry" },
      ],
      ["TC-1.2-01", { folder, module: "1.2 Main User login", subModule: null }],
    ]);
    // The module already there goes in its folder too.
    expect(plan.regrouped).toEqual([
      { module: "1.1 Common OTP rules", folder },
      { module: "1.2 Main User login", folder },
    ]);
    // "Login" keeps TC-FR-1, so it stays.
    expect(plan.removedModules).toEqual([]);
    expect(plan.moves[0]!.from).toEqual({ module: "Login", subModule: null });

    expect(await applyIaOrganize(project.id)).toEqual({
      moved: 2,
      drafts: 1,
      removedModules: [],
      regrouped: 2,
    });
    const grouped = await prisma.module.findMany({
      where: { projectId: project.id },
      select: { name: true, folder: { select: { name: true } } },
      orderBy: { position: "asc" },
    });
    expect(grouped.map((mod) => [mod.name, mod.folder?.name ?? null])).toEqual([
      ["1.1 Common OTP rules", folder],
      ["1.2 Main User login", folder],
      ["Login", null],
    ]);
    const cases = await prisma.testCase.findMany({
      where: { projectId: project.id },
      select: {
        tcId: true,
        subModule: true,
        module: { select: { name: true } },
      },
      orderBy: { tcId: "asc" },
    });
    expect(cases.map((tc) => [tc.tcId, tc.module.name, tc.subModule])).toEqual([
      ["TC-1.1-01", "1.1 Common OTP rules", null],
      ["TC-1.1.2-01", "1.1 Common OTP rules", "1.1.2 OTP expiry"],
      ["TC-1.2-01", "1.2 Main User login", null],
      ["TC-FR-1", "Login", null],
    ]);
    const draft = await prisma.testCaseDraft.findFirstOrThrow({
      where: { projectId: project.id },
    });
    expect([draft.moduleName, draft.subModule]).toEqual([
      "1.2 Main User login",
      null,
    ]);

    // Run again: nothing left to move.
    expect(await planIaOrganize(project.id)).toMatchObject({
      moves: [],
      drafts: 0,
      regrouped: [],
    });
  });

  it("creates folders in IA order, removes the modules it empties, and does nothing without an IA", async () => {
    const { project, module, reqs } = await withIa();
    // Made by hand and empty: kept.
    await prisma.module.create({
      data: { projectId: project.id, name: "Mine", position: 1 },
    });
    const a = await createTestCase(project.id, module.id, "TC-1.2-01");
    await link(a.id, reqs.r12);
    const b = await createTestCase(project.id, module.id, "TC-1.1.2-01");
    await link(b.id, reqs.r112);

    expect((await planIaOrganize(project.id)).removedModules).toEqual([
      "Login",
    ]);
    expect((await applyIaOrganize(project.id)).removedModules).toEqual([
      "Login",
    ]);
    const modules = await prisma.module.findMany({
      where: { projectId: project.id },
      orderBy: { position: "asc" },
    });
    expect(modules.map((mod) => [mod.name, mod.position])).toEqual([
      ["1.1 Common OTP rules", 0],
      ["1.2 Main User login", 1],
      ["Mine", 2],
    ]);

    const bare = await createProject("Bare");
    expect(await planIaOrganize(bare.project.id)).toEqual({
      hasIa: false,
      moves: [],
      drafts: 0,
      unplaced: 0,
      removedModules: [],
      regrouped: [],
    });
    expect(await applyIaOrganize(bare.project.id)).toEqual({
      moved: 0,
      drafts: 0,
      removedModules: [],
      regrouped: 0,
    });
  });

  it("keeps a module that still holds a case in the Trash", async () => {
    const { project, module, reqs } = await withIa();
    const a = await createTestCase(project.id, module.id, "TC-1.2-01");
    await link(a.id, reqs.r12);
    await prisma.testCase.create({
      data: {
        projectId: project.id,
        moduleId: module.id,
        tcId: "TC-OLD",
        title: "old",
        deletedAt: new Date(),
      },
    });
    expect((await applyIaOrganize(project.id)).removedModules).toEqual([]);
    expect(
      await prisma.module.findUnique({ where: { id: module.id } }),
    ).not.toBeNull();
  });

  it("puts the IA folders first, in IA order, and keeps a hand-made one after them", async () => {
    const { project, module, reqs } = await withIa();
    await prisma.iaVersion.updateMany({
      where: { projectId: project.id },
      data: {
        items: [
          item("1", "MODULE", "Login 2FA (OTP)"),
          item("1.1", "FEATURE", "Common OTP rules"),
          item("1.1.2", "SUB_FEATURE", "OTP expiry"),
          item("1.2", "FEATURE", "Main User login"),
          item("2", "MODULE", "Settings"),
          item("2.1", "FEATURE", "Profile"),
        ],
      },
    });
    const r21 = await prisma.requirement.create({
      data: {
        docId: (await prisma.requirement.findUniqueOrThrow({ where: { id: reqs.r11 } })).docId,
        projectId: project.id,
        code: "2.1",
        title: "2.1",
      },
    });
    await prisma.moduleFolder.create({ data: { projectId: project.id, name: "Mine", position: 0 } });
    const a = await createTestCase(project.id, module.id, "TC-2.1-01");
    await link(a.id, r21.id);
    const b = await createTestCase(project.id, module.id, "TC-1.2-01");
    await link(b.id, reqs.r12);

    await applyIaOrganize(project.id);
    const folders = await prisma.moduleFolder.findMany({
      where: { projectId: project.id },
      orderBy: { position: "asc" },
      select: { name: true, modules: { select: { name: true } } },
    });
    expect(folders.map((f) => [f.name, f.modules.map((m) => m.name)])).toEqual([
      ["Login 2FA (OTP)", ["1.2 Main User login"]],
      ["Settings", ["2.1 Profile"]],
      ["Mine", []],
    ]);
  });
});

describe("accepting a draft for an IA requirement", () => {
  it("puts the module it creates in the IA module's folder", async () => {
    const { project, owner, reqs } = await withIa();
    await prisma.requirement.updateMany({ where: { projectId: project.id }, data: { verifiedAt: new Date() } });
    const draft = await prisma.testCaseDraft.create({
      data: {
        projectId: project.id,
        moduleName: "1.2 Main User login",
        title: "Signs in",
        requirementIds: [reqs.r12],
      },
    });
    await reviewDrafts(project.id, owner.id, { action: "accept", ids: [draft.id] });
    const made = await prisma.module.findFirstOrThrow({
      where: { projectId: project.id, name: "1.2 Main User login" },
      select: { folder: { select: { name: true } } },
    });
    expect(made.folder?.name).toBe("Login 2FA (OTP)");
  });
});

describe("the test case tree", () => {
  it("lists every folder, General first then sub-folders in natural order, and counts by result", async () => {
    const { project, module } = await createProject();
    await prisma.module.create({
      data: { projectId: project.id, name: "Empty", position: 5 },
    });
    const add = (
      tcId: string,
      subModule: string | null,
      status: "PASSED" | "FAILED" | "NOT_RUN" = "NOT_RUN",
    ) =>
      prisma.testCase.create({
        data: {
          projectId: project.id,
          moduleId: module.id,
          tcId,
          title: tcId,
          subModule,
          status,
        },
      });
    await add("TC-1", "1.10 Later", "PASSED");
    await add("TC-2", "1.2 Earlier", "FAILED");
    await add("TC-3", "1.2 Earlier");
    await add("TC-4", null);
    const trashed = await add("TC-5", "1.2 Earlier");
    await prisma.testCase.update({
      where: { id: trashed.id },
      data: { deletedAt: new Date() },
    });

    const folder = await prisma.moduleFolder.create({
      data: { projectId: project.id, name: "Authentication" },
    });
    await prisma.module.update({ where: { id: module.id }, data: { folderId: folder.id } });
    await prisma.moduleFolder.create({ data: { projectId: project.id, name: "Spare", position: 1 } });

    const tree = await getCaseTree(project.id);
    expect(tree.modules.map((mod) => [mod.name, mod.total, mod.folderId])).toEqual([
      ["Login", 4, folder.id],
      ["Empty", 0, null],
    ]);
    // A folder counts its modules' cases; an empty one is listed too.
    expect(tree.folders.map((f) => [f.name, f.total, f.PASSED, f.FAILED])).toEqual([
      ["Authentication", 4, 1, 1],
      ["Spare", 0, 0, 0],
    ]);
    const [login] = tree.modules;
    expect(login).toMatchObject({
      name: "Login",
      total: 4,
      PASSED: 1,
      FAILED: 1,
      NOT_RUN: 2,
    });
    expect(login!.subModules.map((sub) => [sub.name, sub.total])).toEqual([
      [null, 1],
      ["1.2 Earlier", 2],
      ["1.10 Later", 1],
    ]);
  });

  it("lists modules named after IA items in code order within their folder", async () => {
    const { project, module } = await createProject();
    const folder = await prisma.moduleFolder.create({ data: { projectId: project.id, name: "QR Collection" } });
    for (const [position, name] of ["3.1 List", "3.4 Detail", "Custom", "3.3 Multi QR"].entries()) {
      await prisma.module.create({ data: { projectId: project.id, name, position: position + 1, folderId: folder.id } });
    }
    const tree = await getCaseTree(project.id);
    expect(tree.modules.map((mod) => mod.name)).toEqual([module.name, "3.1 List", "3.3 Multi QR", "Custom", "3.4 Detail"]);
  });
});
