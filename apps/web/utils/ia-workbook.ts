import * as XLSX from "xlsx";
import type { WorkBook } from "xlsx";

import { IA_TEXT_FIELDS, type IaItemDto, type IaLevel, type IaTextField } from "@wetestcase/dto";

import { compareCodes, depthOf, levelFromText, spellOutIa, type RawIaItem } from "./ia-tree";

/**
 * Reading the IA template's rows into IA items, and laying IA items out as its
 * rows. Server-side: it loads SheetJS, which the browser only loads on demand.
 */

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();

/** Each column of the template, by how its header starts. */
const COLUMNS: { key: "level" | "code" | "parentCode" | IaTextField; header: RegExp }[] = [
  { key: "level", header: /^level\b/ },
  { key: "code", header: /^item id\b/ },
  { key: "parentCode", header: /^parent id\b/ },
  { key: "name", header: /^name\b/ },
  { key: "changeType", header: /^change type\b/ },
  { key: "description", header: /^description\b/ },
  { key: "navigationPath", header: /^navigation path\b/ },
  { key: "steps", header: /^steps\b/ },
  { key: "nextScreen", header: /^next screen\b/ },
  { key: "rules", header: /^business rules\b/ },
  { key: "userRole", header: /^user role\b/ },
  { key: "priority", header: /^priority\b/ },
  { key: "openQuestions", header: /^open questions\b/ },
];

const CANCELLED = /^cancell?ed$/i;
/** How far down a sheet its header row is looked for. */
const SEARCH_ROWS = 30;

/**
 * The items of a filled-in IA template, in sheet order, or null when no sheet
 * has its Level and Name columns.
 *
 * Item IDs are the ones the sheet shows. A row without one (a file whose
 * formulas were never calculated) is numbered as the template's formulas
 * would number it — counting Cancelled rows, which keep their place so the
 * IDs after them do not move, and are then left out.
 */
export function readIaSheet(book: WorkBook): RawIaItem[] | null {
  const names = book.Sheets["IA"] ? ["IA"] : book.SheetNames;
  const hidden = new Set((book.Workbook?.Sheets ?? []).filter((sheet) => sheet.Hidden).map((sheet) => sheet.name));
  for (const name of names) {
    if (hidden.has(name)) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name]!, { header: 1, defval: "", raw: false });
    const cells = (row: unknown[] | undefined) => (row ?? []).map((cell) => String(cell ?? "").trim());
    const headerAt = rows.slice(0, SEARCH_ROWS).findIndex((row) => {
      const header = cells(row).map(normalize);
      return header.some((h) => /^level\b/.test(h)) && header.some((h) => /^name\b/.test(h));
    });
    if (headerAt < 0) continue;

    const header = cells(rows[headerAt]).map(normalize);
    const index = Object.fromEntries(
      COLUMNS.map(({ key, header: pattern }) => [key, header.findIndex((h) => pattern.test(h))]),
    ) as Record<(typeof COLUMNS)[number]["key"], number>;

    const items: RawIaItem[] = [];
    const last: (string | null)[] = [null, null, null, null];
    const childCount = new Map<string, number>();
    for (const row of rows.slice(headerAt + 1)) {
      const values = cells(row);
      const cell = (key: keyof typeof index) => (index[key] >= 0 ? (values[index[key]] ?? "") : "");
      const level = levelFromText(cell("level"));
      if (!level) continue;
      const depth = depthOf(level);
      const parent = depth ? last[depth - 1] : null;
      if (depth && !parent) continue;

      // As the template's formula would number it.
      const counterKey = parent ?? "";
      const n = (childCount.get(counterKey) ?? 0) + 1;
      childCount.set(counterKey, n);
      const position = parent ? `${parent}.${n}` : String(n);
      const code = cell("code") || position;
      last[depth] = code;
      for (let deeper = depth + 1; deeper < last.length; deeper++) last[deeper] = null;

      if (CANCELLED.test(cell("changeType"))) continue;
      const text = Object.fromEntries(IA_TEXT_FIELDS.map((field) => [field, cell(field)])) as Record<IaTextField, string>;
      if (!text.name) continue;
      items.push({ ...text, code, parentCode: cell("parentCode") || parent, level });
    }
    return items;
  }
  return null;
}

/** A row the template's formulas need where an item was dropped, so the IDs after it stay put. */
function placeholder(code: string, parentCode: string | null, level: IaLevel): IaItemDto {
  const text = Object.fromEntries(IA_TEXT_FIELDS.map((field) => [field, ""])) as Record<IaTextField, string>;
  return { ...text, code, parentCode, level, name: "(removed in an earlier version)", changeType: "Cancelled" };
}

const LEVELS: IaLevel[] = ["MODULE", "FEATURE", "SUB_FEATURE", "SUB_FEATURE_L2"];

/**
 * The IA as the template's rows, in sheet order. The template numbers items
 * by their place, so where an Item ID is missing — the item was dropped — a
 * Cancelled row holds its place.
 */
export function iaSheetRows(stored: IaItemDto[]): IaItemDto[] {
  // An IA saved before the shorthand was spelled out is written out in full.
  const items = spellOutIa(stored);
  const children = new Map<string, IaItemDto[]>();
  for (const item of items) {
    const key = item.parentCode ?? "";
    children.set(key, [...(children.get(key) ?? []), item]);
  }
  const rows: IaItemDto[] = [];
  const walk = (parent: string | null, depth: number) => {
    const list = (children.get(parent ?? "") ?? []).slice().sort((a, b) => compareCodes(a.code, b.code));
    const byNumber = new Map(list.map((item) => [Number(item.code.split(".").pop()), item]));
    const max = Math.max(0, ...byNumber.keys());
    for (let n = 1; n <= max; n++) {
      const item = byNumber.get(n);
      const code = parent ? `${parent}.${n}` : String(n);
      if (!item) {
        rows.push(placeholder(code, parent, LEVELS[depth]!));
        continue;
      }
      rows.push(item);
      walk(item.code, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}
