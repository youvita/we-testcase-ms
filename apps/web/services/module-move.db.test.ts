import { beforeEach, describe, expect, it } from "vitest";

import { includingTrash, prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import {
  deleteModule,
  mergeModule,
  renameModule,
  renameSubModule,
} from "./module.service";
import { moveTestCases } from "./test-case.service";

beforeEach(async () => {
  await resetDatabase();
});

const placeOf = async (id: string) => {
  const row = await prisma.testCase.findFirstOrThrow({
    where: { id, ...includingTrash },
    select: { subModule: true, module: { select: { name: true } } },
  });
  return [row.module.name, row.subModule];
};

describe("moving test cases", () => {
  it("moves to another module and sub-module, or to a new module by name", async () => {
    const { project, module } = await createProject();
    const billing = await prisma.module.create({
      data: { projectId: project.id, name: "Billing" },
    });
    const a = await createTestCase(project.id, module.id, "TC-1");
    const b = await createTestCase(project.id, module.id, "TC-2");

    expect(
      await moveTestCases(project.id, {
        ids: [a.id, b.id],
        moduleId: billing.id,
        subModule: "Invoices",
      }),
    ).toMatchObject({
      updated: 2,
      moduleName: "Billing",
    });
    expect(await placeOf(a.id)).toEqual(["Billing", "Invoices"]);

    await moveTestCases(project.id, { ids: [a.id], newModule: "Payments" });
    expect(await placeOf(a.id)).toEqual(["Payments", null]);
    // Naming one the project has reuses it.
    await moveTestCases(project.id, { ids: [b.id], newModule: "Payments" });
    expect(
      await prisma.module.count({
        where: { projectId: project.id, name: "Payments" },
      }),
    ).toBe(1);
  });

  it("refuses another project's module and cases", async () => {
    const { project, module } = await createProject();
    const other = await createProject("Other");
    const a = await createTestCase(project.id, module.id, "TC-1");
    await expect(
      moveTestCases(project.id, { ids: [a.id], moduleId: other.module.id }),
    ).rejects.toThrow(/Module/);
    await expect(
      moveTestCases(other.project.id, {
        ids: [a.id],
        moduleId: other.module.id,
      }),
    ).rejects.toThrow(/Test cases/);
    expect(await placeOf(a.id)).toEqual(["Login", null]);
  });
});

describe("merging a module", () => {
  it("moves its cases, trashed ones too, and removes it", async () => {
    const { project, module } = await createProject();
    const into = await prisma.module.create({
      data: { projectId: project.id, name: "Auth" },
    });
    const a = await prisma.testCase.create({
      data: {
        projectId: project.id,
        moduleId: module.id,
        tcId: "TC-1",
        title: "a",
        subModule: "OTP",
      },
    });
    const trashed = await prisma.testCase.create({
      data: {
        projectId: project.id,
        moduleId: module.id,
        tcId: "TC-2",
        title: "b",
        deletedAt: new Date(),
      },
    });

    expect(await mergeModule(module.id, into.id)).toEqual({
      moved: 2,
      into: "Auth",
    });
    expect(await placeOf(a.id)).toEqual(["Auth", "OTP"]);
    expect(await placeOf(trashed.id)).toEqual(["Auth", null]);
    expect(
      await prisma.module.findUnique({ where: { id: module.id } }),
    ).toBeNull();
  });

  it("refuses itself and another project's module", async () => {
    const { module } = await createProject();
    const other = await createProject("Other");
    await expect(mergeModule(module.id, module.id)).rejects.toThrow(
      /another module/,
    );
    await expect(mergeModule(module.id, other.module.id)).rejects.toThrow(
      /merge into/,
    );
    expect(
      await prisma.module.findUnique({ where: { id: module.id } }),
    ).not.toBeNull();
  });
});

describe("folder actions", () => {
  it("renames a folder and its waiting drafts, refusing a name in use", async () => {
    const { project, module } = await createProject();
    await prisma.module.create({
      data: { projectId: project.id, name: "Billing" },
    });
    await prisma.testCaseDraft.create({
      data: {
        projectId: project.id,
        moduleName: "Login",
        title: "d",
        requirementIds: [],
      },
    });
    await renameModule(module.id, "Sign in");
    expect(
      (await prisma.module.findUniqueOrThrow({ where: { id: module.id } }))
        .name,
    ).toBe("Sign in");
    expect((await prisma.testCaseDraft.findFirstOrThrow()).moduleName).toBe(
      "Sign in",
    );
    await expect(renameModule(module.id, "Billing")).rejects.toThrow(
      /already exists/,
    );
  });

  it("renames or removes a sub-folder on its cases, the Trash too", async () => {
    const { project, module } = await createProject();
    const make = (
      tcId: string,
      subModule: string | null,
      deletedAt: Date | null = null,
    ) =>
      prisma.testCase.create({
        data: {
          projectId: project.id,
          moduleId: module.id,
          tcId,
          title: tcId,
          subModule,
          deletedAt,
        },
      });
    const a = await make("TC-1", "OTP");
    const trashed = await make("TC-2", "OTP", new Date());
    const other = await make("TC-3", "Email");

    expect(
      await renameSubModule(project.id, {
        moduleId: module.id,
        from: "OTP",
        to: "Codes",
      }),
    ).toEqual({
      updated: 2,
    });
    expect(await placeOf(trashed.id)).toEqual(["Login", "Codes"]);
    await renameSubModule(project.id, { moduleId: module.id, from: "Codes" });
    expect(await placeOf(a.id)).toEqual(["Login", null]);
    expect(await placeOf(other.id)).toEqual(["Login", "Email"]);
    await expect(
      renameSubModule(project.id, {
        moduleId: module.id,
        from: "Nope",
        to: "X",
      }),
    ).rejects.toThrow(/Sub-folder/);
  });

  it("deletes from the panel only a folder with no case, not even in the Trash", async () => {
    const { project, module } = await createProject();
    await prisma.testCase.create({
      data: {
        projectId: project.id,
        moduleId: module.id,
        tcId: "TC-1",
        title: "x",
        deletedAt: new Date(),
      },
    });
    await expect(
      deleteModule(module.id, { onlyIfEmpty: true }),
    ).rejects.toThrow(/still has test cases/);
    const empty = await prisma.module.create({
      data: { projectId: project.id, name: "Empty" },
    });
    await deleteModule(empty.id, { onlyIfEmpty: true });
    expect(
      await prisma.module.findUnique({ where: { id: empty.id } }),
    ).toBeNull();
  });
});
