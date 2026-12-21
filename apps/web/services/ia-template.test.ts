import { readFile } from "node:fs/promises";

import JSZip from "jszip";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";

import { detectDocKind } from "@/utils/document-kind";
import { iaTargetVersion, versionDiffers } from "@/utils/ia-sheet";
import { normalizeIa } from "@/utils/ia-tree";
import { iaSheetRows, readIaSheet } from "@/utils/ia-workbook";
import { excelDocumentText } from "@/utils/excel-document";
import { readIaItems } from "@/utils/storyboard";

import { fillCell, fillIaRows, iaTemplateFileName } from "./ia-template.service";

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

describe("the IA as the IA template", () => {
  const raw = [
    { level: "MODULE" as const, name: "Payments", code: "1", description: "Merchants reconcile payments" },
    {
      level: "FEATURE" as const,
      name: "Payment History",
      code: "1.1",
      navigationPath: "Home > Payments > Payment History",
      steps: "1. Tap Filter\n2. Tap Apply -> only payments in range are listed",
      nextScreen: "Payment History",
      rules: "No records: empty state & <hint>",
    },
    // 1.2 was dropped in an earlier version: its row is held by a Cancelled one.
    { level: "FEATURE" as const, name: "Refunds", code: "1.3", navigationPath: "Home > Payments > Refunds", nextScreen: "Refund form" },
    { level: "SUB_FEATURE" as const, name: "Refund form", code: "1.3.1", navigationPath: "Same as parent", nextScreen: "Success toast" },
    { level: "MODULE" as const, name: "Login", code: "2" },
    { level: "FEATURE" as const, name: "Sign in", code: "2.1", navigationPath: "Login", nextScreen: "Home" },
  ];
  const items = normalizeIa(raw);

  async function exported() {
    const zip = await JSZip.loadAsync(await readFile("public/templates/IA_Template.xlsx"));
    const path = "xl/worksheets/sheet1.xml";
    zip.file(path, fillIaRows(await zip.file(path)!.async("string"), items));
    return zip.generateAsync({ type: "nodebuffer" });
  }

  it("lays a dropped item's place out as a Cancelled row, so the template's numbering matches", () => {
    expect(iaSheetRows(items).map((row) => [row.code, row.changeType === "Cancelled"])).toEqual([
      ["1", false],
      ["1.1", false],
      ["1.2", true],
      ["1.3", false],
      ["1.3.1", false],
      ["2", false],
      ["2.1", false],
    ]);
  });

  it("reads back as the same items", async () => {
    const book = XLSX.read(await exported());
    const ia = book.Sheets["IA"]!;
    expect(ia["A10"]?.v).toBe("Module");
    expect(ia["B12"]?.v).toBe("1.2");
    expect(ia["E12"]?.v).toBe("Cancelled");
    expect(normalizeIa(readIaSheet(book)!)).toEqual(items);
  });

  it("numbers rows as the template's formulas do when the file has no IDs", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Level *", "Item ID (auto)", "Parent ID (auto)", "Name *", "Change Type *"],
      ["Module", "", "", "Payments", "New"],
      ["Feature", "", "", "History", "New"],
      ["Feature", "", "", "Dropped", "Cancelled"],
      ["Feature", "", "", "Refunds", "New"],
      ["Sub-feature", "", "", "Refund form", "New"],
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "IA");
    expect(readIaSheet(book)!.map((item) => [item.code, item.parentCode, item.name])).toEqual([
      ["1", null, "Payments"],
      ["1.1", "1", "History"],
      ["1.3", "1", "Refunds"],
      ["1.3.1", "1.3", "Refund form"],
    ]);
  });

  it("is still an IA document when uploaded, with its storyboard", async () => {
    const name = "WeBill365_IA_v1.xlsx";
    const text = excelDocumentText(await exported(), name);
    expect(detectDocKind({ fileName: name, content: text })).toBe("FRD");
    expect(readIaItems(text).map((item) => item.id)).toEqual(["1.1", "1.3", "1.3.1", "2.1"]);
  });
});
