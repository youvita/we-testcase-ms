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

/** A sheet's cells, row by row, blanks kept so indexes are sheet rows - 1. */
const cells = (book: XLSX.WorkBook, name: string) =>
  XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name]!, { header: 1, blankrows: true, defval: "" });

/** The row of a TC ID on the Test Case sheet, 1-based. */
const rowOf = (book: XLSX.WorkBook, tcId: string) => cells(book, "Test Case").findIndex((row) => row[1] === tcId) + 1;

/**
 * The checklist as a client returns it: per TC ID, Status and Comment (I, J)
 * and their name under Verifier (M); and the day they signed, under
 * "Verified by (client)" in the Cover's sign-off table.
 */
function verify(checklist: Buffer, results: Record<string, [string, string, string]>, signedOn?: string | number) {
  const book = XLSX.read(checklist, { type: "buffer" });
  const sheet = book.Sheets["Test Case"]!;
  for (const [tcId, [status, comment, verifier]] of Object.entries(results)) {
    const row = rowOf(book, tcId);
    XLSX.utils.sheet_add_aoa(sheet, [[status, comment]], { origin: `I${row}` });
    XLSX.utils.sheet_add_aoa(sheet, [[verifier]], { origin: `M${row}` });
  }
  if (signedOn !== undefined) {
    const cover = cells(book, "Cover");
    const table = cover.findIndex((row) => row[1] === "Sign-Off");
    const dateRow = cover.findIndex((row, index) => index > table && row[1] === "Date") + 1;
    XLSX.utils.sheet_add_aoa(book.Sheets.Cover!, [[signedOn]], { origin: `E${dateRow}` });
  }
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/** The value beside a label on the Cover. */
const coverValue = (book: XLSX.WorkBook, label: string) => cells(book, "Cover").find((row) => row[1] === label)?.[2];

describe("client results from a returned UAT checklist", () => {
  it("records each case the client verified, labelled with the client, and leaves the case text alone", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const signOut = await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await createTestCase(project.id, module.id, "TC-3", "Remember me");

    const returned = verify(
      await buildUatChecklist(project.id),
      { "TC-1": ["Passed", "", "Sokha"], "TC-2": ["failed", "Button does nothing", "Sokha"] },
      "2026-12-05",
    );
    // The client edited a title: it must not come back.
    const book = XLSX.read(returned, { type: "buffer" });
    XLSX.utils.sheet_add_aoa(book.Sheets["Test Case"]!, [["Renamed by the client"]], { origin: `D${rowOf(book, "TC-1")}` });
    const file = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const preview = await previewClientResults(project.id, file);
    expect(preview).toMatchObject({
      results: { passed: 1, failed: 1, blocked: 0 },
      testers: ["Sokha"],
      // TC-3: no name under Verifier.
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
    const completedBook = XLSX.read(completed, { type: "buffer" });
    expect(coverValue(completedBook, "Document No.")).toBe(preview.checklistNo);
    expect(coverValue(completedBook, "Status")).toBe("Completed by the client: 2 of 3 test cases verified");
    const verdict = (tcId: string) => {
      const row = cells(completedBook, "Test Case")[rowOf(completedBook, tcId) - 1]!;
      return [row[8], row[9], row[12]];
    };
    expect(["TC-1", "TC-2", "TC-3"].map(verdict)).toEqual([
      ["Passed", "", "Sokha"],
      ["Failed", "Button does nothing", "Sokha"],
      ["Not Run", "", ""],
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
      verify(
        await buildUatChecklist(project.id),
        { "TC-1": ["Passed", "", "Sokha"], "TC-2": ["Failed", "Button does nothing", "Sokha"] },
        "2026-12-05",
      ),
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

  it("offers Status as a dropdown and Test Date as a date, and reads the sign-off date as typed", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const signIn = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    await recordExecution(signIn.id, qa.id, { status: "PASSED" });
    const checklist = await buildUatChecklist(project.id);

    const files = await JSZip.loadAsync(checklist);
    const sheetXml = await files.file("xl/worksheets/sheet2.xml")!.async("string");
    const row = rowOf(XLSX.read(checklist, { type: "buffer" }), "TC-1");
    expect(sheetXml).toContain(`sqref="I${row}"`);
    expect(sheetXml).toContain('<formula1>"Passed,Failed,Blocked,Not Run"</formula1>');
    expect(sheetXml).toMatch(new RegExp(`<dataValidation type="date"[^>]*sqref="K${row}"`));
    // Test Date is left empty, formatted to show a date once one is typed.
    expect(XLSX.read(checklist, { type: "buffer" }).Sheets["Test Case"]![`K${row}`]?.v).toBeUndefined();
    expect(await files.file("xl/styles.xml")!.async("string")).toContain('formatCode="dd mmm yyyy"');

    // As Excel stores a typed date: 5 Dec 2026 is day 46361.
    await importClientResults(project.id, qa.id, verify(checklist, { "TC-1": ["Passed", "", "Sokha"] }, 46361));
    const theirs = await prisma.testExecution.findFirstOrThrow({ where: { testCaseId: signIn.id, clientTester: "Sokha" } });
    expect(theirs.comment).toContain("tested 2026-12-05");
  });

  it("names the rows it cannot record, and records the rest", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    await createTestCase(project.id, module.id, "TC-1", "Sign in");
    await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await createTestCase(project.id, module.id, "TC-3", "Remember me");
    const checklist = verify(await buildUatChecklist(project.id), {
      "TC-1": ["Maybe", "", "Sokha"],
      "TC-2": ["Passed", "", "Sokha"],
      "TC-3": ["Blocked", "No test data", "-"],
    });
    // A case the project does not have (any more).
    const book = XLSX.read(checklist, { type: "buffer" });
    const gone = rowOf(book, "TC-2");
    XLSX.utils.sheet_add_aoa(book.Sheets["Test Case"]!, [["TC-404"]], { origin: `B${gone}` });
    const file = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const preview = await previewClientResults(project.id, file);
    expect(preview.results).toEqual({ passed: 0, failed: 0, blocked: 1 });
    expect(preview.problems).toEqual([
      { row: rowOf(book, "TC-1"), tcId: "TC-1", reason: 'Verified, but Status "Maybe" is not Passed, Failed or Blocked' },
      { row: gone, tcId: "TC-404", reason: "No test case with this TC ID in the project" },
    ]);
    await importClientResults(project.id, qa.id, file);
    expect((await prisma.testExecution.findFirstOrThrow()).clientTester).toBe("-");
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
