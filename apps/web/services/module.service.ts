import { includingTrash, prisma } from "@/lib/prisma";
import { badRequest, conflict, notFound } from "@/lib/api";
import type { ModuleInput } from "@/lib/validations";
import type { ModuleProgress, Platform } from "@/types";
import { buildBreakdown } from "@/utils/stats";

import { assertProjectExists } from "./project.service";

export async function listModules(projectId: string) {
  return prisma.module.findMany({
    where: { projectId },
    orderBy: [{ position: "asc" }, { name: "asc" }],
    include: { _count: { select: { testCases: { where: { deletedAt: null } } } } },
  });
}

/**
 * Each module's platform: the one most of its cases are on (a tie goes to
 * the first in PLATFORMS order). Modules with no cases are left out.
 */
export async function moduleMainPlatforms(projectId: string): Promise<Record<string, Platform>> {
  const groups = await prisma.testCase.groupBy({
    by: ["moduleId", "platform"],
    where: { projectId },
    _count: { _all: true },
  });
  const order: Platform[] = ["WEB", "API", "IOS", "ANDROID"];
  const best = new Map<string, { platform: Platform; count: number }>();
  for (const group of groups) {
    const platform = group.platform as Platform;
    const count = group._count._all;
    const current = best.get(group.moduleId);
    if (
      !current ||
      count > current.count ||
      (count === current.count && order.indexOf(platform) < order.indexOf(current.platform))
    ) {
      best.set(group.moduleId, { platform, count });
    }
  }
  return Object.fromEntries([...best].map(([id, { platform }]) => [id, platform]));
}

/**
 * Per-module status roll-up for the progress panel.
 *
 * One groupBy for the whole project, then folded onto the module list, so a
 * project with 50 modules still costs two queries.
 */
export async function getModuleProgress(
  projectId: string,
): Promise<ModuleProgress[]> {
  const [modules, grouped] = await Promise.all([
    prisma.module.findMany({
      where: { projectId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
    prisma.testCase.groupBy({
      by: ["moduleId", "status"],
      where: { projectId },
      _count: { _all: true },
    }),
  ]);

  const byModule = new Map<string, Record<string, number>>();
  for (const row of grouped) {
    const entry = byModule.get(row.moduleId) ?? {};
    entry[row.status] = row._count._all;
    byModule.set(row.moduleId, entry);
  }

  return modules.map((m) => ({
    moduleId: m.id,
    moduleName: m.name,
    ...buildBreakdown(byModule.get(m.id) ?? {}),
  }));
}

export async function createModule(projectId: string, input: ModuleInput) {
  await assertProjectExists(projectId);

  const name = input.name.trim();
  const duplicate = await prisma.module.findUnique({
    where: { projectId_name: { projectId, name } },
    select: { id: true },
  });
  if (duplicate) {
    throw conflict(`A module named "${name}" already exists in this project`);
  }

  // Append to the end unless an explicit position was supplied.
  const position =
    input.position && Number(input.position) > 0
      ? Number(input.position)
      : await prisma.module.count({ where: { projectId } });

  return prisma.module.create({
    data: {
      projectId,
      name,
      description: input.description ?? null,
      position,
    },
  });
}

export async function updateModule(moduleId: string, input: ModuleInput) {
  const existing = await prisma.module.findUnique({
    where: { id: moduleId },
    select: { id: true, projectId: true },
  });
  if (!existing) throw notFound("Module");

  const name = input.name.trim();
  const duplicate = await prisma.module.findFirst({
    where: { projectId: existing.projectId, name, NOT: { id: moduleId } },
    select: { id: true },
  });
  if (duplicate) {
    throw conflict(`A module named "${name}" already exists in this project`);
  }

  return prisma.module.update({
    where: { id: moduleId },
    data: {
      name,
      description: input.description ?? null,
      ...(input.position !== undefined
        ? { position: Number(input.position) }
        : {}),
    },
  });
}

/**
 * Delete a module. Test cases inside it cascade, so this is destructive — the
 * API layer requires an explicit confirmation and reports the case count first.
 */
export async function deleteModule(moduleId: string, { onlyIfEmpty = false } = {}) {
  const existing = await prisma.module.findUnique({
    where: { id: moduleId },
    select: { id: true },
  });
  if (!existing) throw notFound("Module");
  // The folder panel deletes only empty folders: the Trash counts, since
  // deleting the module would destroy what is in it.
  if (onlyIfEmpty && (await prisma.testCase.count({ where: { moduleId, ...includingTrash } })) > 0) {
    throw conflict("This folder still has test cases (in the Trash too, perhaps). Merge it or move them first.");
  }

  await prisma.module.delete({ where: { id: moduleId } });
}

/**
 * Renames a module, and the drafts waiting for review that name it, so
 * accepting one does not bring the old name back.
 */
export async function renameModule(moduleId: string, rawName: string) {
  const name = rawName.trim();
  const existing = await prisma.module.findUnique({
    where: { id: moduleId },
    select: { id: true, projectId: true, name: true },
  });
  if (!existing) throw notFound("Module");
  if (existing.name === name) return { id: existing.id, name };
  const duplicate = await prisma.module.findFirst({
    where: { projectId: existing.projectId, name, NOT: { id: moduleId } },
    select: { id: true },
  });
  if (duplicate) throw conflict(`A folder named "${name}" already exists. Merge into it instead.`);

  await prisma.$transaction([
    prisma.module.update({ where: { id: moduleId }, data: { name } }),
    prisma.testCaseDraft.updateMany({
      where: { projectId: existing.projectId, status: "PENDING", moduleName: existing.name },
      data: { moduleName: name },
    }),
  ]);
  return { id: existing.id, name };
}

/**
 * Renames a sub-module on every case in it, those in the Trash too, and on
 * the drafts waiting for review there; with no new name its cases go back to
 * the module itself. Renaming to a sub-module the module has merges the two.
 */
export async function renameSubModule(
  projectId: string,
  input: { moduleId: string; from: string; to?: string },
): Promise<{ updated: number }> {
  const mod = await prisma.module.findFirst({
    where: { id: input.moduleId, projectId },
    select: { name: true },
  });
  if (!mod) throw notFound("Module");
  const [cases] = await prisma.$transaction([
    prisma.testCase.updateMany({
      where: { projectId, moduleId: input.moduleId, subModule: input.from, ...includingTrash },
      data: { subModule: input.to ?? null },
    }),
    prisma.testCaseDraft.updateMany({
      where: { projectId, status: "PENDING", moduleName: mod.name, subModule: input.from },
      data: { subModule: input.to ?? null },
    }),
  ]);
  if (cases.count === 0) throw notFound("Sub-folder");
  return { updated: cases.count };
}

/**
 * Moves every case of a module — those in the Trash too, which deleting the
 * module would destroy — into another module of the same project, then
 * removes the emptied one. Sub-modules keep their names; cases keep their
 * TC IDs, results and links.
 */
export async function mergeModule(sourceId: string, targetId: string): Promise<{ moved: number; into: string }> {
  if (sourceId === targetId) throw badRequest("Choose another module to merge into.");
  const [source, target] = await Promise.all([
    prisma.module.findUnique({ where: { id: sourceId }, select: { id: true, projectId: true } }),
    prisma.module.findUnique({ where: { id: targetId }, select: { id: true, projectId: true, name: true } }),
  ]);
  if (!source) throw notFound("Module");
  if (!target || target.projectId !== source.projectId) throw notFound("Module to merge into");

  const moved = await prisma.$transaction(async (tx) => {
    const { count } = await tx.testCase.updateMany({
      where: { moduleId: sourceId, ...includingTrash },
      data: { moduleId: targetId },
    });
    await tx.module.delete({ where: { id: sourceId } });
    return count;
  });
  return { moved, into: target.name };
}

/**
 * Resolve a module by name inside a project, creating it when absent.
 *
 * Used by the Excel importer: sheets reference modules by name, and QA should
 * not have to pre-create every module before importing.
 */
export async function findOrCreateModuleByName(
  projectId: string,
  rawName: string,
  positionHint: number,
): Promise<{ id: string; created: boolean; name: string }> {
  const name = rawName.trim() || "Unassigned";

  const existing = await prisma.module.findUnique({
    where: { projectId_name: { projectId, name } },
    select: { id: true },
  });
  if (existing) return { id: existing.id, created: false, name };

  const created = await prisma.module.create({
    data: { projectId, name, position: positionHint },
    select: { id: true },
  });
  return { id: created.id, created: true, name };
}
