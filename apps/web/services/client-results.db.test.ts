import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { testCaseQuerySchema } from "@/lib/validations";

import { importClientResults, previewClientResults } from "./client-results.service";
import { deleteExecution, recordExecution } from "./execution.service";
import { listTestCases } from "./test-case.service";
import JSZip from "jszip";

import { buildClientAcceptancePdf, buildClientPackage, buildUatChecklist } from "./report.service";

beforeEach(resetDatabase);

/** The checklist as a client returns it: results typed into rows 2, 3, … */
function fillIn(checklist: Buffer, rows: (string | null)[][]) {
  const book = XLSX.read(checklist, { type: "buffer" });
  const sheet = book.Sheets["UAT Checklist"]!;
  // Client's Result, Client's Comment, Verified By, Verify Date are columns L to O.
  rows.forEach((cells, index) => XLSX.utils.sheet_add_aoa(sheet, [cells], { origin: `L${index + 2}` }));
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("client results from a returned UAT checklist", () => {
  it("records each result on its case, labelled with the client, and leaves the case text alone", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const signIn = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const signOut = await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await createTestCase(project.id, module.id, "TC-3", "Remember me");

    const returned = fillIn(await buildUatChecklist(project.id), [
      ["Pass", "", "Sokha", "2026-12-05"],
      ["fail", "Button does nothing", "Sokha", "2026-12-05"],
      [null],
    ]);
    // The client edited a title: it must not come back.
    const book = XLSX.read(returned, { type: "buffer" });
    XLSX.utils.sheet_add_aoa(book.Sheets["UAT Checklist"]!, [["Renamed by the client"]], { origin: "D2" });
    const file = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const preview = await previewClientResults(project.id, file);
    expect(preview).toMatchObject({
      results: { passed: 1, failed: 1, blocked: 0 },
      testers: ["Sokha"],
      blank: 1,
      problems: [],
    });
    expect(preview.checklistNo).toMatch(/^PROJECT-UAT-\d{8}$/);
    expect(await prisma.testExecution.count()).toBe(0);

    const summary = await importClientResults(project.id, qa.id, file);
    expect(summary.recorded).toBe(2);

    const failed = await prisma.testExecution.findFirstOrThrow({ where: { testCaseId: signOut.id } });
    expect(failed).toMatchObject({
      status: "FAILED",
      actualResult: "Button does nothing",
      clientTester: "Sokha",
      clientChecklistNo: preview.checklistNo,
      testerId: qa.id,
    });
    expect(failed.comment).toContain("tested 2026-12-05");
    const cases = await prisma.testCase.findMany({ orderBy: { tcId: "asc" }, select: { title: true, status: true } });
    expect(cases).toEqual([
      { title: "Sign in", status: "PASSED" },
      { title: "Sign out", status: "FAILED" },
      { title: "Remember me", status: "NOT_RUN" },
    ]);

    // The acceptance now reports what the client found.
    const pdf = await buildClientAcceptancePdf(project.id);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    // The final package carries the checklist as the client completed it,
    // under the number of the one they returned.
    const { zip, stem } = await buildClientPackage(project.id);
    const completed = await (await JSZip.loadAsync(zip)).files[`${stem}-uat-checklist-completed.xlsx`]!.async("nodebuffer");
    const returnedBook = XLSX.read(completed, { type: "buffer" });
    const cover = XLSX.utils.sheet_to_json<string[]>(returnedBook.Sheets.Cover!, { header: 1 });
    expect(cover.find((row) => row[0] === "Document No.")?.[1]).toBe(preview.checklistNo);
    expect(cover.find((row) => row[0] === "Status")?.[1]).toBe("Completed by the client: 2 of 3 test cases verified");
    const rows = XLSX.utils.sheet_to_json<unknown[]>(returnedBook.Sheets["UAT Checklist"]!, { header: 1 }).slice(1);
    // The date as a real date: day 46361 is 5 Dec 2026. Untested, it is left empty.
    expect(rows.map((row) => row.slice(11))).toEqual([
      ["Pass", "", "Sokha", 46361],
      ["Fail", "Button does nothing", "Sokha", 46361],
      ["", "", ""],
    ]);
  });

  it("marks and filters the cases whose latest result is the client's", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const signOut = await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await createTestCase(project.id, module.id, "TC-3", "Remember me");
    await importClientResults(
      project.id,
      qa.id,
      fillIn(await buildUatChecklist(project.id), [
        ["Pass", "", "Sokha", "2026-12-05"],
        ["Fail", "Button does nothing", "Sokha", "2026-12-05"],
      ]),
    );
    const list = async (clientFeedback?: string) =>
      (await listTestCases(project.id, testCaseQuerySchema.parse({ clientFeedback }))).items;

    expect((await list("yes")).map((tc) => tc.tcId)).toEqual(["TC-1", "TC-2"]);
    expect((await list("failed")).map((tc) => tc.tcId)).toEqual(["TC-2"]);
    expect((await list()).map((tc) => tc.clientResult)).toEqual([
      { tester: "Sokha", remarks: null, testedOn: "2026-12-05" },
      { tester: "Sokha", remarks: "Button does nothing", testedOn: "2026-12-05" },
      null,
    ]);

    // Our retest after the fix is the latest now: no longer the client's.
    const retest = await recordExecution(signOut.id, qa.id, { status: "PASSED" });
    expect((await list("yes")).map((tc) => tc.tcId)).toEqual(["TC-1"]);
    // Taking the retest back makes the client's Fail the latest again.
    await deleteExecution(retest.id, { id: qa.id, role: "QA" });
    expect((await list("failed")).map((tc) => tc.tcId)).toEqual(["TC-2"]);
  });

  it("gives the client a Date column that takes dates, and reads them back as typed", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const signIn = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const checklist = await buildUatChecklist(project.id);

    const files = await JSZip.loadAsync(checklist);
    const sheetXml = await files.file("xl/worksheets/sheet2.xml")!.async("string");
    // Status (H) and Client's Result (L) are dropdowns.
    expect(sheetXml).toMatch(/<dataValidation type="list"[^>]*sqref="H2:H501"[^>]*><formula1>&quot;Passed,Failed,Blocked,Not Run&quot;/);
    expect(sheetXml).toMatch(/<dataValidation type="list"[^>]*sqref="L2:L501"[^>]*><formula1>&quot;Pass,Fail,Blocked&quot;/);
    // Our Test Date (K) and the client's Verify Date (O) take dates.
    expect(sheetXml).toMatch(/<dataValidation type="date"[^>]*sqref="K2:K501"/);
    expect(sheetXml).toMatch(/<dataValidation type="date"[^>]*sqref="O2:O501"/);
    expect(sheetXml).toMatch(/<col min="11" max="11"[^>]* style="3"\/>/);
    // The client's columns, L to O, are shaded, header (4) and cells (5, or 6
    // for the date) alike, empty ones included through the column style.
    expect(sheetXml.match(/<c r="[L-O]1" s="(\d)"/g)).toEqual(['<c r="L1" s="4"', '<c r="M1" s="4"', '<c r="N1" s="4"', '<c r="O1" s="4"']);
    expect(sheetXml).toMatch(/<col min="12" max="12"[^>]* style="5"\/>/);
    expect(sheetXml).toMatch(/<col min="15" max="15"[^>]* style="6"\/>/);
    expect(sheetXml).not.toMatch(/<c r="[A-K]1" s="4"/);
    const styles = await files.file("xl/styles.xml")!.async("string");
    expect(styles).toContain('<xf numFmtId="14"');
    expect(styles).toContain('<fgColor rgb="FFFFF2CC"/>');

    // As Excel stores a typed date: 5 Dec 2026 is day 46361.
    const book = XLSX.read(checklist, { type: "buffer" });
    XLSX.utils.sheet_add_aoa(book.Sheets["UAT Checklist"]!, [["Pass", "", "Sokha", 46361]], { origin: "L2" });
    await importClientResults(project.id, qa.id, XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    expect((await prisma.testExecution.findFirstOrThrow({ where: { testCaseId: signIn.id } })).comment).toContain(
      "tested 2026-12-05",
    );

    // And the completed checklist writes it back as a date, not text.
    const { zip, stem } = await buildClientPackage(project.id);
    const completed = await (await JSZip.loadAsync(zip)).files[`${stem}-uat-checklist-completed.xlsx`]!.async("nodebuffer");
    const cell = XLSX.read(completed, { type: "buffer" }).Sheets["UAT Checklist"]!.O2;
    expect(cell).toMatchObject({ t: "n", v: 46361 });
  });

  it("names the rows it cannot record, and records the rest", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const checklist = await buildUatChecklist(project.id);
    const book = XLSX.read(checklist, { type: "buffer" });
    XLSX.utils.sheet_add_aoa(
      book.Sheets["UAT Checklist"]!,
      [
        [2, "TC-404", "Login", "Gone", "", "", "", "", "", "", "", "Pass"],
        [3, "TC-1", "Login", "Again", "", "", "", "", "", "", "", "Maybe"],
      ],
      { origin: "A3" },
    );
    XLSX.utils.sheet_add_aoa(book.Sheets["UAT Checklist"]!, [["Blocked", "No test data"]], { origin: "L2" });
    const file = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const preview = await previewClientResults(project.id, file);
    expect(preview.results).toEqual({ passed: 0, failed: 0, blocked: 1 });
    expect(preview.problems).toEqual([
      { row: 3, tcId: "TC-404", reason: "No test case with this TC ID in the project" },
      { row: 4, tcId: "TC-1", reason: 'Result "Maybe" is not Pass, Fail or Blocked' },
    ]);
    // No "Tested By": recorded as the client, unnamed.
    await importClientResults(project.id, qa.id, file);
    expect((await prisma.testExecution.findFirstOrThrow()).clientTester).toBe("Client");
  });

  it("still reads a checklist issued with the old Result, Remarks, Tested By, Date columns", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const signIn = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["No.", "TC ID", "Module", "Test Case", "Preconditions", "Steps", "Expected Result", "Result", "Remarks", "Tested By", "Date"],
        [1, "TC-1", "Login", "Sign in", "", "", "", "Fail", "Button does nothing", "Sokha", "2026-12-05"],
      ]),
      "UAT Checklist",
    );
    await importClientResults(project.id, qa.id, XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
    expect(await prisma.testExecution.findFirstOrThrow({ where: { testCaseId: signIn.id } })).toMatchObject({
      status: "FAILED",
      actualResult: "Button does nothing",
      clientTester: "Sokha",
    });
  });

  it("turns away a file that is not a UAT checklist", async () => {
    const { project } = await createProject();
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["TC ID", "Test Case"]]), "Test Cases");
    const file = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;

    await expect(previewClientResults(project.id, file)).rejects.toThrow(/not a UAT checklist/);
  });
});
