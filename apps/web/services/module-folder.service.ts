import { conflict, notFound } from "@/lib/api";
import { prisma, type Tx } from "@/lib/prisma";

import { assertProjectExists } from "./project.service";

/*
 * Folders in the test case list. A folder only groups modules
 * ("Authentication" → "1.1 Login 2FA" → "1.1.2 OTP expiry"): cases stay in
 * their modules, and deleting a folder leaves its modules ungrouped.
 */

async function assertNameFree(projectId: string, name: string, exceptId?: string) {
  const duplicate = await prisma.moduleFolder.findFirst({
    where: { projectId, name, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true },
  });
  if (duplicate) throw conflict(`A folder named "${name}" already exists in this project`);
}

/** A new folder, last in the order. */
export async function createModuleFolder(projectId: string, rawName: string) {
  await assertProjectExists(projectId);
  const name = rawName.trim();
  await assertNameFree(projectId, name);
  const position = await prisma.moduleFolder.count({ where: { projectId } });
  return prisma.moduleFolder.create({
    data: { projectId, name, position },
    select: { id: true, name: true },
  });
}

export async function renameModuleFolder(folderId: string, rawName: string) {
  const folder = await prisma.moduleFolder.findUnique({
    where: { id: folderId },
    select: { projectId: true },
  });
  if (!folder) throw notFound("Folder");
  const name = rawName.trim();
  await assertNameFree(folder.projectId, name, folderId);
  return prisma.moduleFolder.update({
    where: { id: folderId },
    data: { name },
    select: { id: true, name: true },
  });
}

/** Moves a folder to `position` among the project's other folders (0 first). */
export async function moveModuleFolder(folderId: string, position: number) {
  const folder = await prisma.moduleFolder.findUnique({ where: { id: folderId }, select: { projectId: true } });
  if (!folder) throw notFound("Folder");
  await prisma.$transaction(async (tx) => {
    const folders = await tx.moduleFolder.findMany({
      where: { projectId: folder.projectId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, position: true },
    });
    const others = folders.filter((row) => row.id !== folderId);
    const order = [...others.slice(0, position), { id: folderId }, ...others.slice(position)];
    for (const [index, row] of order.entries()) {
      if (folders.find((f) => f.id === row.id)?.position !== index) {
        await tx.moduleFolder.update({ where: { id: row.id }, data: { position: index } });
      }
    }
  });
}

/** Deletes a folder; its modules, and their cases, stay, in no folder. */
export async function deleteModuleFolder(folderId: string) {
  const { count } = await prisma.moduleFolder.deleteMany({ where: { id: folderId } });
  if (count === 0) throw notFound("Folder");
}

/** Puts a module in a folder of its project, or (null) in none. */
export async function setModuleFolder(moduleId: string, folderId: string | null) {
  const mod = await prisma.module.findUnique({
    where: { id: moduleId },
    select: { projectId: true },
  });
  if (!mod) throw notFound("Module");
  let folderName: string | null = null;
  if (folderId) {
    const folder = await prisma.moduleFolder.findFirst({
      where: { id: folderId, projectId: mod.projectId },
      select: { name: true },
    });
    if (!folder) throw notFound("Folder");
    folderName = folder.name;
  }
  await prisma.module.update({ where: { id: moduleId }, data: { folderId } });
  return { moduleId, folderId, folder: folderName };
}

/** The id of the project's folder with this name, made (last) when there is none. */
export async function folderIdNamed(tx: Tx, projectId: string, name: string): Promise<string> {
  const found = await tx.moduleFolder.findUnique({
    where: { projectId_name: { projectId, name } },
    select: { id: true },
  });
  if (found) return found.id;
  const position = await tx.moduleFolder.count({ where: { projectId } });
  return (await tx.moduleFolder.create({ data: { projectId, name, position }, select: { id: true } })).id;
}
