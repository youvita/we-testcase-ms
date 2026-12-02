import { readFile } from "node:fs/promises";
import path from "node:path";

import JSZip from "jszip";

import { notFound } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { IA_PROJECT_CELL, IA_VERSION_CELL } from "@/utils/ia-sheet";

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
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Puts text in an empty cell of the sheet's XML, keeping its style. */
export function fillCell(xml: string, ref: string, text: string): string {
  const cell = new RegExp(`<c r="${ref}"((?: s="\\d+")?)[^>]*?/>`);
  return xml.replace(cell, (_match, style: string) => `<c r="${ref}"${style} t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`);
}

/** "WeBill365_IA_Template.xlsx": the name with what a file name cannot hold left out. */
export function iaTemplateFileName(projectName: string) {
  const name = projectName.replace(/[\\/:*?"<>|]+/g, " ").trim().replace(/\s+/g, "_");
  return name ? `${name}_IA_Template.xlsx` : "IA_Template.xlsx";
}

export async function iaTemplateFor(projectId: string): Promise<{ fileName: string; content: Buffer }> {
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
  zip.file(sheetPath, sheet);

  return {
    fileName: iaTemplateFileName(project.name),
    content: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  };
}
