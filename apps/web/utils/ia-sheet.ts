import type { WorkBook } from "xlsx";

/**
 * The IA template's header cells (public/templates/IA_Template.xlsx): the
 * project's name and the Target Version, next to their labels on the IA sheet.
 */
export const IA_PROJECT_CELL = "B4";
export const IA_VERSION_CELL = "F4";

/** The template's first item row, and how many rows it has formulas for. */
export const IA_FIRST_ROW = 10;
export const IA_MAX_ROWS = 500;

/**
 * The Target Version typed in an IA sheet; null for any other workbook, or
 * when it is left empty. Only the template: its labels sit where it puts them.
 */
export function iaTargetVersion(book: WorkBook): string | null {
  const ia = book.Sheets["IA"];
  if (!ia) return null;
  const label = (ref: string) => String(ia[ref]?.v ?? "").trim();
  if (label("A4") !== "Product / Project" || label("E4") !== "Target Version") return null;
  const cell = ia[IA_VERSION_CELL];
  const version = String(cell?.w ?? cell?.v ?? "").trim();
  return version || null;
}

/** Whether a sheet's Target Version names another release than the project's. */
export function versionDiffers(sheet: string | null, project: string | null | undefined): sheet is string {
  if (!sheet) return false;
  return sheet.toLowerCase() !== (project ?? "").trim().toLowerCase();
}
