import type { ExecutionStatus } from "@prisma/client";

import { includingTrash, prisma } from "@/lib/prisma";
import type {
  CasePlace,
  CaseTreeCounts,
  CaseTreeDto,
  IaOrganizePlanDto,
  IaOrganizeResult,
} from "@wetestcase/dto";
import { iaFolderNames, iaModuleOrder, iaPlacement, placingCode, splitIaCode, type IaPlacement } from "@/utils/ia-placement";
import { compareCodes } from "@/utils/ia-tree";

import { currentIaItems } from "./ia.service";
import { folderIdNamed } from "./module-folder.service";

const natural = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

const emptyCounts = (): CaseTreeCounts => ({
  total: 0,
  NOT_RUN: 0,
  PASSED: 0,
  FAILED: 0,
  BLOCKED: 0,
});

const addCounts = (into: CaseTreeCounts, from: CaseTreeCounts) => {
  for (const key of Object.keys(into) as (keyof CaseTreeCounts)[]) into[key] += from[key];
};

/**
 * The test case list's navigator: the folders grouping modules, in their
 * order, each counting its modules' cases; then every module, in the project's module order,
 * with its sub-modules in natural order — which, for cases organized by the
 * IA ("1.1.2 OTP expiry"), is the IA's order. Cases with no sub-module come
 * first (the list calls them General).
 */
export async function getCaseTree(projectId: string): Promise<CaseTreeDto> {
  const [folders, modules, groups] = await Promise.all([
    prisma.moduleFolder.findMany({
      where: { projectId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
    prisma.module.findMany({
      where: { projectId },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      select: { id: true, name: true, folderId: true },
    }),
    prisma.testCase.groupBy({
      by: ["moduleId", "subModule", "status"],
      where: { projectId },
      _count: { _all: true },
    }),
  ]);

  const bySub = new Map<string, Map<string | null, CaseTreeCounts>>();
  for (const group of groups) {
    const subs =
      bySub.get(group.moduleId) ?? new Map<string | null, CaseTreeCounts>();
    const counts = subs.get(group.subModule) ?? emptyCounts();
    counts[group.status as ExecutionStatus] += group._count._all;
    counts.total += group._count._all;
    subs.set(group.subModule, counts);
    bySub.set(group.moduleId, subs);
  }

  const byFolder = new Map(folders.map((folder) => [folder.id, emptyCounts()]));
  const treeModules = inIaOrder(modules).map((mod) => {
    // An empty module shows too: one just made, waiting for cases.
    const subs = bySub.get(mod.id) ?? new Map<string | null, CaseTreeCounts>();
    const counts = emptyCounts();
    for (const sub of subs.values()) addCounts(counts, sub);
    const folderCounts = mod.folderId ? byFolder.get(mod.folderId) : undefined;
    if (folderCounts) addCounts(folderCounts, counts);
    const subModules = [...subs.entries()]
      .map(([name, sub]) => ({ name, ...sub }))
      // Cases on the module itself (General) first, then the named ones.
      .sort((a, b) => (a.name === null ? -1 : b.name === null ? 1 : natural(a.name, b.name)));
    return { id: mod.id, name: mod.name, folderId: folderCounts ? mod.folderId : null, ...counts, subModules };
  });
  return {
    folders: folders.map((folder) => ({ ...folder, ...(byFolder.get(folder.id) ?? emptyCounts()) })),
    modules: treeModules,
  };
}

/**
 * Modules in their order, except that within a folder the ones named after
 * an IA item ("3.3 Multi QR Code") follow their codes: one made after
 * Organize by IA ran (by accepting a draft) would otherwise sit at the end.
 * They keep the places they hold; only who holds which changes.
 */
function inIaOrder<T extends { name: string; folderId: string | null }>(modules: T[]): T[] {
  const result = [...modules];
  const groups = new Map<string | null, number[]>();
  modules.forEach((mod, index) => {
    if (!splitIaCode(mod.name).code) return;
    groups.set(mod.folderId, [...(groups.get(mod.folderId) ?? []), index]);
  });
  for (const slots of groups.values()) {
    const sorted = slots
      .map((index) => modules[index]!)
      .sort((a, b) => compareCodes(splitIaCode(a.name).code!, splitIaCode(b.name).code!));
    slots.forEach((slot, i) => (result[slot] = sorted[i]!));
  }
  return result;
}

const samePlace = (a: CasePlace, b: IaPlacement) => a.module === b.module && (a.subModule ?? null) === b.subModule;

/** Where each case and pending draft verifying the IA belongs, and where it is. */
async function organizePlan(projectId: string) {
  const items = await currentIaItems(projectId);
  if (items.length === 0) return { hasIa: false, items, cases: [], drafts: [], unplaced: 0, emptied: [], regrouped: [] };

  const [cases, drafts, iaRequirements, modules, perModule] = await Promise.all([
    prisma.testCase.findMany({
      where: { projectId },
      orderBy: { tcId: "asc" },
      select: {
        id: true,
        tcId: true,
        title: true,
        subModule: true,
        module: { select: { id: true, name: true } },
        requirements: {
          where: { requirement: { doc: { iaManaged: true } } },
          select: { requirement: { select: { code: true } } },
        },
      },
    }),
    prisma.testCaseDraft.findMany({
      where: { projectId, status: "PENDING" },
      select: { id: true, moduleName: true, subModule: true, requirementIds: true },
    }),
    prisma.requirement.findMany({
      where: { projectId, doc: { iaManaged: true } },
      select: { id: true, code: true },
    }),
    prisma.module.findMany({ where: { projectId }, select: { id: true, name: true, folder: { select: { name: true } } } }),
    // The Trash too: a module holding a trashed case is not empty.
    prisma.testCase.groupBy({ by: ["moduleId"], where: { projectId, ...includingTrash }, _count: { _all: true } }),
  ]);
  const iaCode = new Map(iaRequirements.map((req) => [req.id, req.code]));
  const known = new Set(items.map((item) => item.code));

  // The folder each IA module belongs in, from the cases placed there.
  const folderOf = new Map<string, string>();
  let unplaced = 0;
  const caseMoves: { id: string; tcId: string; title: string; fromModuleId: string; from: CasePlace; to: IaPlacement }[] =
    [];
  for (const testCase of cases) {
    const codes = testCase.requirements.map((link) => link.requirement.code).filter((code) => known.has(code));
    const code = placingCode(testCase.tcId, codes);
    const to = code ? iaPlacement(items, code) : null;
    if (!to) {
      unplaced += 1;
      continue;
    }
    if (to.folder && !folderOf.has(to.module)) folderOf.set(to.module, to.folder);
    const from = { module: testCase.module.name, subModule: testCase.subModule };
    if (!samePlace(from, to)) {
      caseMoves.push({ id: testCase.id, tcId: testCase.tcId, title: testCase.title, fromModuleId: testCase.module.id, from, to });
    }
  }

  const draftMoves: { id: string; to: IaPlacement }[] = [];
  for (const draft of drafts) {
    // The first requirement, as accepting names the TC ID from it.
    const code = draft.requirementIds.map((id) => iaCode.get(id)).find((c) => c !== undefined && known.has(c));
    const to = code ? iaPlacement(items, code) : null;
    if (to && !samePlace({ module: draft.moduleName, subModule: draft.subModule }, to)) {
      draftMoves.push({ id: draft.id, to });
    }
  }

  // Modules the moves empty — not ones that were empty already, which
  // someone may have made on purpose, nor ones cases move into.
  const left = new Map(perModule.map((row) => [row.moduleId, row._count._all]));
  for (const move of caseMoves) left.set(move.fromModuleId, (left.get(move.fromModuleId) ?? 0) - 1);
  const targets = new Set(caseMoves.map((move) => move.to.module));
  const movedOut = new Set(caseMoves.map((move) => move.fromModuleId));
  const emptied = modules.filter(
    (mod) => movedOut.has(mod.id) && (left.get(mod.id) ?? 0) === 0 && !targets.has(mod.name),
  );

  // Modules there will be, put in their IA module's folder.
  const emptiedIds = new Set(emptied.map((mod) => mod.id));
  const current = new Map(modules.filter((mod) => !emptiedIds.has(mod.id)).map((mod) => [mod.name, mod.folder?.name ?? null]));
  const regrouped = [...folderOf.entries()]
    .filter(([module, folder]) => (current.has(module) || targets.has(module)) && current.get(module) !== folder)
    .map(([module, folder]) => ({ module, folder }));

  return { hasIa: true, items, cases: caseMoves, drafts: draftMoves, unplaced, emptied, regrouped };
}

/** What "Organize by IA" would move, shown before it does. */
export async function planIaOrganize(projectId: string): Promise<IaOrganizePlanDto> {
  const plan = await organizePlan(projectId);
  return {
    hasIa: plan.hasIa,
    moves: plan.cases.map((move) => ({
      testCaseId: move.id,
      tcId: move.tcId,
      title: move.title,
      from: move.from,
      to: move.to,
    })),
    drafts: plan.drafts.length,
    unplaced: plan.unplaced,
    removedModules: plan.emptied.map((mod) => mod.name),
    regrouped: plan.regrouped,
  };
}

/**
 * Moves every case verifying the IA into its feature's folder and
 * sub-feature's sub-folder, and the drafts waiting for review with them.
 * Worked out again here, so it moves what is true now rather than what the
 * preview showed. Modules it needs are created; the IA's modules then come
 * first, in the IA's order, and modules the moves left empty are removed.
 * Each IA module's feature modules go in a folder named after it (made as
 * needed); the IA's folders come first, in its order.
 * Nothing else about a case changes: its TC ID, results and links stay.
 */
export async function applyIaOrganize(projectId: string): Promise<IaOrganizeResult> {
  const plan = await organizePlan(projectId);
  if (plan.cases.length === 0 && plan.drafts.length === 0 && plan.regrouped.length === 0) {
    return { moved: 0, drafts: 0, removedModules: [], regrouped: 0 };
  }

  await prisma.$transaction(
    async (tx) => {
      const moduleIds = new Map(
        (await tx.module.findMany({ where: { projectId }, select: { id: true, name: true } })).map((mod) => [
          mod.name,
          mod.id,
        ]),
      );
      for (const move of plan.cases) {
        let moduleId = moduleIds.get(move.to.module);
        if (!moduleId) {
          moduleId = (
            await tx.module.create({
              data: { projectId, name: move.to.module, position: moduleIds.size },
              select: { id: true },
            })
          ).id;
          moduleIds.set(move.to.module, moduleId);
        }
        await tx.testCase.update({ where: { id: move.id }, data: { moduleId, subModule: move.to.subModule } });
      }
      for (const draft of plan.drafts) {
        await tx.testCaseDraft.update({
          where: { id: draft.id },
          data: { moduleName: draft.to.module, subModule: draft.to.subModule },
        });
      }
      if (plan.emptied.length > 0) {
        await tx.module.deleteMany({ where: { id: { in: plan.emptied.map((mod) => mod.id) } } });
      }

      // The IA's folders first, in its order; the rest after, as they were.
      const rows = await tx.module.findMany({
        where: { projectId },
        orderBy: [{ position: "asc" }, { name: "asc" }],
        select: { id: true, name: true, position: true },
      });
      const iaOrder = new Map(iaModuleOrder(plan.items).map((name, index) => [name, index]));
      const ordered = [
        ...rows.filter((row) => iaOrder.has(row.name)).sort((a, b) => iaOrder.get(a.name)! - iaOrder.get(b.name)!),
        ...rows.filter((row) => !iaOrder.has(row.name)),
      ];
      for (const [position, row] of ordered.entries()) {
        if (row.position !== position) await tx.module.update({ where: { id: row.id }, data: { position } });
      }

      if (plan.regrouped.length > 0) {
        for (const { module, folder } of plan.regrouped) {
          const folderId = await folderIdNamed(tx, projectId, folder);
          await tx.module.updateMany({ where: { projectId, name: module }, data: { folderId } });
        }
        const folders = await tx.moduleFolder.findMany({
          where: { projectId },
          orderBy: [{ position: "asc" }, { name: "asc" }],
          select: { id: true, name: true, position: true },
        });
        const folderOrder = new Map(iaFolderNames(plan.items).map((name, index) => [name, index]));
        const orderedFolders = [
          ...folders
            .filter((row) => folderOrder.has(row.name))
            .sort((a, b) => folderOrder.get(a.name)! - folderOrder.get(b.name)!),
          ...folders.filter((row) => !folderOrder.has(row.name)),
        ];
        for (const [position, row] of orderedFolders.entries()) {
          if (row.position !== position) await tx.moduleFolder.update({ where: { id: row.id }, data: { position } });
        }
      }
    },
    { timeout: 60_000 },
  );
  return {
    moved: plan.cases.length,
    drafts: plan.drafts.length,
    removedModules: plan.emptied.map((mod) => mod.name),
    regrouped: plan.regrouped.length,
  };
}
