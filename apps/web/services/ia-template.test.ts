import { readFile } from "node:fs/promises";

import JSZip from "jszip";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { detectDocKind } from "@/utils/document-kind";
import { iaTargetVersion, versionDiffers } from "@/utils/ia-sheet";
import { excelDocumentText } from "@/utils/excel-document";

import { fillCell, iaTemplateFileName } from "./ia-template.service";

describe("the IA template for a project", () => {
  it("is named after the project", () => {
    expect(iaTemplateFileName("WeBill365")).toBe("WeBill365_IA_Template.xlsx");
    expect(iaTemplateFileName("Weloan365 Mobile Banking")).toBe("Weloan365_Mobile_Banking_IA_Template.xlsx");
    expect(iaTemplateFileName("A/B: test?")).toBe("A_B_test_IA_Template.xlsx");
    expect(iaTemplateFileName("  ")).toBe("IA_Template.xlsx");
  });

  it("fills in the project and version, and still reads as an FRD", async () => {
    const zip = await JSZip.loadAsync(await readFile("public/templates/IA_Template.xlsx"));
    const sheetPath = "xl/worksheets/sheet1.xml";
    let sheet = await zip.file(sheetPath)!.async("string");
    sheet = fillCell(sheet, "B4", "WeBill365 & <Co>");
    sheet = fillCell(sheet, "F4", "v2.1");
    zip.file(sheetPath, sheet);
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const ia = XLSX.read(buffer).Sheets["IA"]!;
    expect(ia["B4"]?.v).toBe("WeBill365 & <Co>");
    expect(ia["F4"]?.v).toBe("v2.1");
    expect(ia["A4"]?.v).toBe("Product / Project");

    const name = "WeBill365_IA_Template.xlsx";
    expect(detectDocKind({ fileName: name, content: excelDocumentText(buffer, name) })).toBe("FRD");
  });

  it("reads the Target Version a PM typed, and only from the IA template", async () => {
    const zip = await JSZip.loadAsync(await readFile("public/templates/IA_Template.xlsx"));
    const path = "xl/worksheets/sheet1.xml";
    const xml = await zip.file(path)!.async("string");
    const withVersion = async (version: string | null) => {
      zip.file(path, version === null ? xml : fillCell(xml, "F4", version));
      return XLSX.read(await zip.generateAsync({ type: "nodebuffer" }));
    };
    expect(iaTargetVersion(await withVersion(" 1.4.3 "))).toBe("1.4.3");
    expect(iaTargetVersion(await withVersion(null))).toBeNull();

    const other = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(other, XLSX.utils.aoa_to_sheet([["Target Version", "9.9"]]), "IA");
    expect(iaTargetVersion(other)).toBeNull();
  });

  it("tells when the sheet is for another version than the project", () => {
    expect(versionDiffers("1.4.3", "1.4.2")).toBe(true);
    expect(versionDiffers("1.0", null)).toBe(true);
    expect(versionDiffers("V2.0", " v2.0 ")).toBe(false);
    expect(versionDiffers(null, "1.4.2")).toBe(false);
  });
});
