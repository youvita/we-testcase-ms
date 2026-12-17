import { readFile } from "node:fs/promises";
import path from "node:path";

import JSZip from "jszip";
import * as XLSX from "xlsx";

import { badRequest, notFound } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { IA_LEVEL_LABELS, type IaItemDto, type IaVersionDto } from "@wetestcase/dto";
import { IA_FIRST_ROW, IA_MAX_ROWS, IA_PROJECT_CELL, IA_VERSION_CELL } from "@/utils/ia-sheet";
import { iaSheetRows, readIaSheet } from "@/utils/ia-workbook";

import { createIaProposal } from "./ia.service";

/**
 * The IA template, filled in for one project: its name in "Product / Project"
 * and its version in "Target Version", saved as "<Project>_IA_Template.xlsx".
 * Everything else in the sheet is left exactly as it is.
 */

/** In dev the app runs from apps/web; the standalone server also chdirs there. */
const TEMPLATE_PATHS = [
  path.join(process.cwd(), "public/templates/IA_Template.xlsx"),
  path.join(process.cwd(), "apps/web/public/templates/IA_Template.xlsx"),
];


async function readTemplate(): Promise<Buffer> {
  for (const file of TEMPLATE_PATHS) {
    try {
      return await readFile(file);
    } catch {
      // Try the next place.
    }
  }
  throw new Error("The IA template is missing from public/templates.");
}

const escapeXml = (text: string) =>
  text
    // Characters XML cannot hold at all.
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Puts text in an empty cell of the sheet's XML, keeping its style. */
export function fillCell(xml: string, ref: string, text: string): string {
  const cell = new RegExp(`<c r="${ref}"((?: s="\\d+")?)[^>]*?/>`);
  return xml.replace(
    cell,
    (_match, style: string) => `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`,
  );
}

/**
 * Gives a formula cell the value it shows until the sheet is recalculated —
 * what a reader that does not calculate (SheetJS, an import) sees.
 */
export function fillFormulaValue(xml: string, ref: string, text: string): string {
  const cell = new RegExp(`<c r="${ref}"((?: s="\\d+")?)>(<f>[\\s\\S]*?</f>)<v ?/>`);
  return xml.replace(cell, (_match, style: string, formula: string) => `<c r="${ref}"${style} t="str">${formula}<v>${escapeXml(text)}</v>`);
}

/** "WeBill365_IA_Template.xlsx": the name with what a file name cannot hold left out. */
export function iaTemplateFileName(projectName: string) {
  const name = projectName.replace(/[\\/:*?"<>|]+/g, " ").trim().replace(/\s+/g, "_");
  return name ? `${name}_IA_Template.xlsx` : "IA_Template.xlsx";
}

export async function iaTemplateFor(
  projectId: string,
  items: IaItemDto[] = [],
): Promise<{ fileName: string; content: Buffer }> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true, version: true },
  });
  if (!project) throw notFound("Project");

  const zip = await JSZip.loadAsync(await readTemplate());
  const sheetPath = "xl/worksheets/sheet1.xml";
  let sheet = await zip.file(sheetPath)!.async("string");
  sheet = fillCell(sheet, IA_PROJECT_CELL, project.name);
  if (project.version?.trim()) sheet = fillCell(sheet, IA_VERSION_CELL, project.version.trim());
  if (items.length) sheet = fillIaRows(sheet, items);
  zip.file(sheetPath, sheet);

  return {
    fileName: iaTemplateFileName(project.name),
    content: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  };
}

/** The template's columns after Item ID and Parent ID, as the IA item's fields. */
const ROW_COLUMNS = [
  ["D", "name"],
  ["E", "changeType"],
  ["F", "description"],
  ["G", "navigationPath"],
  ["H", "steps"],
  ["I", "nextScreen"],
  ["J", "rules"],
  ["K", "userRole"],
  ["L", "priority"],
  ["M", "openQuestions"],
] as const;

/**
 * Writes the IA into the template's item rows. Item ID and Parent ID keep
 * their formulas — Excel numbers the rows itself, and arrives at the same
 * IDs because a dropped item's place is held by a Cancelled row — and get
 * the IDs as their values until it does.
 */
export function fillIaRows(xml: string, items: IaItemDto[]): string {
  const rows = iaSheetRows(items);
  if (rows.length > IA_MAX_ROWS) {
    throw badRequest(`The IA template holds ${IA_MAX_ROWS} rows; this IA needs ${rows.length}.`);
  }
  return xml.replace(/<row r="(\d+)"[^>]*>[\s\S]*?<\/row>/g, (row, number: string) => {
    const item = rows[Number(number) - IA_FIRST_ROW];
    if (!item || Number(number) < IA_FIRST_ROW) return row;
    let filled = fillCell(row, `A${number}`, IA_LEVEL_LABELS[item.level]);
    filled = fillFormulaValue(filled, `B${number}`, item.code);
    filled = fillFormulaValue(filled, `C${number}`, item.parentCode ?? "");
    for (const [column, field] of ROW_COLUMNS) {
      if (item[field]) filled = fillCell(filled, `${column}${number}`, item[field]);
    }
    return filled;
  });
}

/** The IA (a version of it, or the proposal) as the filled-in IA template. */
export async function iaWorkbookFor(projectId: string, version: IaVersionDto) {
  const file = await iaTemplateFor(projectId, version.items);
  const label = version.version ? `v${version.version}` : "proposed";
  return { ...file, fileName: file.fileName.replace(/_IA_Template\.xlsx$|\.xlsx$/, `_IA_${label}.xlsx`) };
}

/**
 * A filled-in IA template, as a proposal to review: no AI, the rows as the
 * sheet has them. Items the IA already has are matched by Item ID.
 */
export async function importIaWorkbook(
  projectId: string,
  userId: string,
  file: { fileName: string; content: Buffer },
): Promise<IaVersionDto> {
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(file.content, { type: "buffer" });
  } catch {
    throw badRequest("This file could not be read as a spreadsheet.");
  }
  const items = readIaSheet(book);
  if (!items) throw badRequest("This is not the IA template: no sheet has its Level and Name columns.");
  if (!items.length) throw badRequest("The IA sheet has no rows filled in.");
  return createIaProposal(projectId, userId, {
    origin: "EXCEL",
    items,
    summary: `Imported from ${file.fileName}`,
  });
}
