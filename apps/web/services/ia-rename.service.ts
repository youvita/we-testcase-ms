import { includingTrash, prisma } from "@/lib/prisma";
import { badRequest } from "@/lib/api";
import { tcIdStem, type IaRenameDto, type IaRenamePlanDto, type IaRenameResult } from "@wetestcase/dto";
import { placingCode } from "@/utils/ia-placement";
import { compareCodes } from "@/utils/ia-tree";

import { currentIaItems } from "./ia.service";

/**
 * "Rename to IA codes": cases written before the IA keep the TC IDs of their
 * old documents (TC-2FA-B01-S02-05) after they are linked to the IA. This
 * gives each the ID a case drafted from its IA item would get — TC-1.1.1-01,
 * the first numbers no case of the project has — and keeps the old one in
 * `formerTcIds`, which client result sheets, Excel re-imports and search
 * still match. Results, history, scripts and links stay: they hang on the
 * case, not on its ID.
 */

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

async function renamePlan(projectId: string): Promise<IaRenamePlanDto> {
  const items = await currentIaItems(projectId);
  if (items.length === 0) return { hasIa: false, renames: [] };
  const known = new Map(items.map((item) => [item.code, item]));

  const [cases, taken] = await Promise.all([
    prisma.testCase.findMany({
      where: { projectId, requirements: { some: { requirement: { status: "ACTIVE", doc: { iaManaged: true } } } } },
      select: {
        id: true,
        tcId: true,
        requirements: {
          where: { requirement: { status: "ACTIVE", doc: { iaManaged: true } } },
          select: { requirement: { select: { code: true } } },
        },
      },
    }),
    // Cases in the Trash keep their IDs, so none is handed out again.
    prisma.testCase.findMany({ where: { projectId, tcId: { startsWith: "TC-" }, ...includingTrash }, select: { tcId: true } }),
  ]);
  const used = new Set(taken.map((row) => row.tcId.toLowerCase()));

  const byCode = new Map<string, { id: string; tcId: string }[]>();
  for (const testCase of cases) {
    const codes = testCase.requirements.map((link) => link.requirement.code).filter((code) => known.has(code));
    const code = placingCode(testCase.tcId, codes);
    if (!code) continue;
    // Named after its item already, by drafting or an earlier rename.
    if (new RegExp(`^TC-${escape(tcIdStem(code))}-\\d+$`, "i").test(testCase.tcId)) continue;
    byCode.set(code, [...(byCode.get(code) ?? []), testCase]);
  }

  const renames: IaRenameDto[] = [];
  for (const code of [...byCode.keys()].sort(compareCodes)) {
    const item = known.get(code)!;
    const prefix = `TC-${tcIdStem(code)}-`;
    let n = 1;
    for (const testCase of byCode.get(code)!.sort((a, b) => natural(a.tcId, b.tcId))) {
      let to = `${prefix}${String(n).padStart(2, "0")}`;
      while (used.has(to.toLowerCase())) to = `${prefix}${String(++n).padStart(2, "0")}`;
      used.add(to.toLowerCase());
      renames.push({ testCaseId: testCase.id, from: testCase.tcId, to, code, item: `${code} ${item.name}` });
    }
  }
  return { hasIa: true, renames };
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** What "Rename to IA codes" would rename, shown before it does. */
export function planIaRename(projectId: string): Promise<IaRenamePlanDto> {
  return renamePlan(projectId);
}

/**
 * Rename the chosen cases (all when none are named), worked out again now so
 * the IDs are free at this moment. Each case's old ID goes in formerTcIds.
 */
export async function applyIaRename(projectId: string, testCaseIds?: string[]): Promise<IaRenameResult> {
  const plan = await renamePlan(projectId);
  if (!plan.hasIa) throw badRequest("This project has no IA yet. Apply an IA version on Requirements first.");
  const chosen = testCaseIds ? new Set(testCaseIds) : null;
  const renames = plan.renames.filter((rename) => !chosen || chosen.has(rename.testCaseId));
  if (renames.length === 0) return { renamed: 0 };

  await prisma.$transaction(
    async (tx) => {
      for (const rename of renames) {
        await tx.testCase.update({
          where: { id: rename.testCaseId },
          data: { tcId: rename.to, formerTcIds: { push: rename.from } },
        });
      }
    },
    { timeout: 60_000 },
  );
  return { renamed: renames.length };
}
