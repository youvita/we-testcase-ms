import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { testCaseQuerySchema } from "@/lib/validations";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";
import { workbook } from "@/test/workbook";

import { previewClientResults } from "./client-results.service";
import { applyIaRename, planIaRename } from "./ia-rename.service";
import { previewImport } from "./import.service";
import { buildUatChecklist } from "./report.service";
import { listTestCases } from "./test-case.service";

beforeEach(resetDatabase);

const item = (code: string, level: string, name: string) => ({
  code,
  parentCode: code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null,
  level,
  name,
});

/** An applied IA (1 › 1.1 › 1.1.1), and cases linked to it under their old IDs. */
async function setup() {
  const { project, module } = await createProject();
  const qa = await createUser("QA");
  await prisma.iaVersion.create({
    data: {
      projectId: project.id,
      createdById: qa.id,
      origin: "MANUAL",
      status: "APPLIED",
      version: 1,
      items: [item("1", "MODULE", "Login (2FA)"), item("1.1", "FEATURE", "Verification code"), item("1.1.1", "SUB_FEATURE", "Code entry")],
    },
  });
  const ia = await prisma.requirementDoc.create({
    data: { projectId: project.id, createdById: qa.id, kind: "FRD", title: "IA", content: "x", charCount: 1, iaManaged: true },
  });
  const req = async (code: string) =>
    (await prisma.requirement.create({ data: { docId: ia.id, projectId: project.id, code, title: code } })).id;
  const r11 = await req("1.1");
  const r111 = await req("1.1.1");

  const linked = async (tcId: string, requirementId: string) => {
    const testCase = await createTestCase(project.id, module.id, tcId);
    await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId } });
    return testCase;
  };
  const b06 = await linked("TC-2FA-B01-S02-06", r111);
  const b05 = await linked("TC-2FA-B01-S02-05", r111);
  const c11 = await linked("TC-FR-C11-01", r11);
  // Drafted from the IA: named after its item already.
  await linked("TC-1.1.1-01", r111);
  // In the Trash, its ID still taken.
  const trashed = await linked("TC-1.1.1-02", r111);
  await prisma.testCase.update({ where: { id: trashed.id }, data: { deletedAt: new Date() } });
  // Not linked to the IA: left alone.
  await createTestCase(project.id, module.id, "TC-API-01");
  await prisma.testCase.update({ where: { id: b05.id }, data: { status: "PASSED" } });
  return { project, module, cases: { b05, b06, c11 } };
}

describe("renaming test cases to IA codes", () => {
  it("gives linked cases free IA-style IDs, keeping the old ones", async () => {
    const { project, cases } = await setup();

    const plan = await planIaRename(project.id);
    expect(plan.renames.map((rename) => `${rename.from} → ${rename.to} (${rename.item})`)).toEqual([
      "TC-FR-C11-01 → TC-1.1-01 (1.1 Verification code)",
      "TC-2FA-B01-S02-05 → TC-1.1.1-03 (1.1.1 Code entry)",
      "TC-2FA-B01-S02-06 → TC-1.1.1-04 (1.1.1 Code entry)",
    ]);

    // Only the ones kept.
    expect(await applyIaRename(project.id, [cases.b05.id, cases.b06.id])).toEqual({ renamed: 2 });
    const renamed = await prisma.testCase.findUniqueOrThrow({ where: { id: cases.b05.id } });
    expect(renamed).toMatchObject({ tcId: "TC-1.1.1-03", formerTcIds: ["TC-2FA-B01-S02-05"], status: "PASSED" });
    expect((await planIaRename(project.id)).renames.map((rename) => rename.from)).toEqual(["TC-FR-C11-01"]);
  });

  it("still finds a renamed case by its old ID: search, client result sheets and Excel re-imports", async () => {
    const { project } = await setup();
    // The client got the checklist before the rename.
    const checklist = await buildUatChecklist(project.id);
    await applyIaRename(project.id);

    const found = await listTestCases(project.id, testCaseQuerySchema.parse({ search: "tc-2fa-b01-s02-05" }));
    expect(found.items.map((testCase) => testCase.tcId)).toEqual(["TC-1.1.1-03"]);

    const book = XLSX.read(checklist, { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets["Test Case"]!, { header: 1, blankrows: true, defval: "" });
    const row = rows.findIndex((cells) => cells[1] === "TC-2FA-B01-S02-05") + 1;
    XLSX.utils.sheet_add_aoa(book.Sheets["Test Case"]!, [["Passed", ""]], { origin: `I${row}` });
    XLSX.utils.sheet_add_aoa(book.Sheets["Test Case"]!, [["Sokha"]], { origin: `M${row}` });
    const returned = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const preview = await previewClientResults(project.id, returned);
    expect(preview.problems).toEqual([]);
    expect(preview.results.passed).toBe(1);

    const reimport = await previewImport(project.id, {
      buffer: workbook({ Cases: [["TC ID", "Module", "Test Case", "Platform"], ["TC-2FA-B01-S02-06", "Login", "Same case", ""]] }),
      fileName: "cases.xlsx",
    });
    expect(reimport).toMatchObject({ duplicates: 1, newCases: 0 });
  });

  it("does nothing without an IA", async () => {
    const { project, module } = await createProject();
    await createTestCase(project.id, module.id, "TC-1");
    expect(await planIaRename(project.id)).toEqual({ hasIa: false, renames: [] });
    await expect(applyIaRename(project.id)).rejects.toThrow(/no IA yet/);
  });
});
