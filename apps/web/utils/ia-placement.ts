import type { IaItemDto } from "@wetestcase/dto";

import { compareCodes } from "./ia-tree";

/**
 * Where a case belongs in the test case list: the folder (its IA module,
 * "Authentication"), the module (its feature) and the sub-module.
 */
export type IaPlacement = { folder: string | null; module: string; subModule: string | null };

/**
 * The folder and sub-folder (module and sub-module) for a case verifying the
 * IA item `code`: its feature, "1.1 Common OTP rules", and within it its
 * sub-feature, "1.1.2 OTP expiry" — numbered, so folders keep the IA's order.
 * A case on the feature itself has no sub-module (the list shows it under
 * General); a deeper item's case goes in its sub-feature. The IA module above
 * them names the folder grouping those modules. An item with no feature above
 * it — a module — is placed by the module's name, in its own folder. Null when
 * the IA has no such item.
 */
export function iaPlacement(items: IaItemDto[], code: string): IaPlacement | null {
  const byCode = new Map(items.map((item) => [item.code, item]));
  const at: Partial<Record<IaItemDto["level"], IaItemDto>> = {};
  for (let item = byCode.get(code); item; item = item.parentCode ? byCode.get(item.parentCode) : undefined) {
    at[item.level] ??= item;
  }
  const label = (item: IaItemDto) => `${item.code} ${item.name.trim()}`.slice(0, 120);
  const folder = at.MODULE ? at.MODULE.name.trim().slice(0, 120) || null : null;
  if (at.FEATURE) {
    return { folder, module: label(at.FEATURE), subModule: at.SUB_FEATURE ? label(at.SUB_FEATURE) : null };
  }
  if (at.MODULE) return { folder, module: at.MODULE.name.trim().slice(0, 120), subModule: null };
  return null;
}

/** Every folder the IA places modules in, in the IA's order. */
export function iaFolderNames(items: IaItemDto[]): string[] {
  const names = new Set<string>();
  for (const item of [...items].sort((a, b) => compareCodes(a.code, b.code))) {
    const placed = iaPlacement(items, item.code);
    if (placed?.folder) names.add(placed.folder);
  }
  return [...names];
}

/** Every module the IA places cases in, in the IA's order. */
export function iaModuleOrder(items: IaItemDto[]): string[] {
  const names = new Set<string>();
  for (const item of [...items].sort((a, b) => compareCodes(a.code, b.code))) {
    const placed = iaPlacement(items, item.code);
    if (placed) names.add(placed.module);
  }
  return [...names];
}

/**
 * Which of a case's requirement codes places it: the one its TC ID was made
 * from (TC-1.2.3-01 → 1.2.3), else the first in IA order.
 */
export function placingCode(
  tcId: string | null,
  codes: string[],
): string | undefined {
  const fromId = tcId?.match(/^TC-(.+)-\d+$/)?.[1];
  if (fromId && codes.includes(fromId)) return fromId;
  return [...codes].sort(compareCodes)[0];
}

/**
 * A module or sub-module name as Organize by IA writes it, "6.1 2FA / OTP
 * Settings", split into its IA code and its name. No code: the name as it is.
 */
export function splitIaCode(name: string): { code: string | null; label: string } {
  const match = /^(\d+(?:\.\d+)*)\s+(\S.*)$/.exec(name.trim());
  return match ? { code: match[1]!, label: match[2]! } : { code: null, label: name };
}
