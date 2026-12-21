import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import {
  createModuleFolder,
  moveModuleFolder,
  deleteModuleFolder,
  renameModuleFolder,
  setModuleFolder,
} from "./module-folder.service";

beforeEach(resetDatabase);

describe("module folders", () => {
  it("group modules", async () => {
    const { project, module } = await createProject();
    const folder = await createModuleFolder(project.id, "  Authentication ");
    expect(folder.name).toBe("Authentication");
    expect(await setModuleFolder(module.id, folder.id)).toMatchObject({ folder: "Authentication" });
    expect((await prisma.module.findUniqueOrThrow({ where: { id: module.id } })).folderId).toBe(folder.id);
  });

  it("refuse a duplicate name and a folder of another project", async () => {
    const { project, module } = await createProject();
    const folder = await createModuleFolder(project.id, "Authentication");
    const second = await createModuleFolder(project.id, "Payments");
    await expect(createModuleFolder(project.id, "Authentication")).rejects.toThrow(/already exists/);
    await expect(renameModuleFolder(second.id, "Authentication")).rejects.toThrow(/already exists/);
    expect((await renameModuleFolder(folder.id, "Auth")).name).toBe("Auth");

    const elsewhere = await createProject("Other");
    const foreign = await createModuleFolder(elsewhere.project.id, "Theirs");
    await expect(setModuleFolder(module.id, foreign.id)).rejects.toThrow(/Folder/);
  });

  it("leave their modules and cases when deleted, in no folder", async () => {
    const { project, module } = await createProject();
    await createTestCase(project.id, module.id, "TC-1");
    const folder = await createModuleFolder(project.id, "Authentication");
    await setModuleFolder(module.id, folder.id);

    await deleteModuleFolder(folder.id);
    const after = await prisma.module.findUniqueOrThrow({ where: { id: module.id }, include: { _count: { select: { testCases: true } } } });
    expect([after.folderId, after._count.testCases]).toEqual([null, 1]);
    await expect(deleteModuleFolder(folder.id)).rejects.toThrow(/Folder/);

    // And a module taken out of its folder.
    const again = await createModuleFolder(project.id, "Again");
    await setModuleFolder(module.id, again.id);
    await setModuleFolder(module.id, null);
    expect((await prisma.module.findUniqueOrThrow({ where: { id: module.id } })).folderId).toBeNull();
  });

  it("moves a folder up or down among the others", async () => {
    const { project } = await createProject();
    const [a, , c] = [
      await createModuleFolder(project.id, "A"),
      await createModuleFolder(project.id, "B"),
      await createModuleFolder(project.id, "C"),
    ];
    const order = async () =>
      (await prisma.moduleFolder.findMany({ where: { projectId: project.id }, orderBy: { position: "asc" } })).map(
        (folder) => folder.name,
      );
    await moveModuleFolder(c.id, 0);
    expect(await order()).toEqual(["C", "A", "B"]);
    await moveModuleFolder(c.id, 2);
    expect(await order()).toEqual(["A", "B", "C"]);
    await moveModuleFolder(a.id, 1);
    expect(await order()).toEqual(["B", "A", "C"]);
    await expect(moveModuleFolder("nope", 0)).rejects.toThrow(/Folder/);
  });
});
