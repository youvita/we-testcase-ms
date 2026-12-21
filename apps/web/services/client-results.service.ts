import type { ExecutionStatus } from "@prisma/client";
import * as XLSX from "xlsx";

import { badRequest } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import type { ClientResultsPreview, ClientResultsSummary } from "@/types";
import { cellToString } from "@/utils/excel";
import { formerIdForms } from "@/utils/former-tc-ids";

import { writeExecution } from "./execution.service";
import { TEST_CASE_SHEET } from "./uat-checklist-sheets";

/**
 * Bringing a client's verification back in: the UAT checklist (see
 * buildUatChecklist) they filled in outside the app and returned. Each row
 * with a Result becomes a test result on its case, recorded by the QA member
 * who imports it and labelled with the client's name — so the client's
 * failures reach the developers like any other, and the client acceptance can
 * report what the client found.
 *
 * Only results are read. The case text in the file (steps, expected result…)
 * is never written back, even if the client edited it.
 */

/** The sheet a checklist issued before 8 Dec 2026 kept its cases on. */
const LEGACY_CHECKLIST_SHEET = "UAT Checklist";
const COVER_SHEET = "Cover";

const RESULTS: Record<string, ExecutionStatus> = {
  pass: "PASSED",
  passed: "PASSED",
  fail: "FAILED",
  failed: "FAILED",
  blocked: "BLOCKED",
};

type ClientRow = {
  row: number;
  tcId: string;
  status: ExecutionStatus;
  remarks: string;
  testedBy: string;
  date: string;
};



/**
 * The Date cell as "2026-12-05". A date typed in Excel is a day number (days
 * since 30 Dec 1899), turned into a calendar date in UTC so no time zone moves
 * it; text the client typed instead stays as written.
 */
function dateText(cell: unknown) {
  if (typeof cell !== "number") return cellToString(cell);
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(cell) * 86_400_000).toISOString().slice(0, 10);
}

/** "UAT (https://uat.example.com)" on the Cover → "UAT". */
function environmentFromCover(value: string) {
  return value.replace(/\s*\(.*\)\s*$/, "").trim();
}

function isNamed(cell: unknown, name: string) {
  return cellToString(cell).toLowerCase() === name.toLowerCase();
}

function readChecklist(buffer: Buffer) {
  let workbook: XLSX.WorkBook;
  try {
    // Dates stay Excel's day numbers (see dateText): read as JavaScript
    // dates they would land in this server's time zone, a day early in UTC+7.
    workbook = XLSX.read(buffer, { type: "buffer" });
  } catch {
    throw badRequest("The file could not be read as an Excel workbook");
  }
  const cover = workbook.Sheets[COVER_SHEET];
  const coverRows = cover ? XLSX.utils.sheet_to_json<unknown[]>(cover, { header: 1, defval: "" }) : [];
  // The value beside a label: "Document No." | "ACME-UAT-20261208".
  const coverValue = (...labels: string[]) => {
    for (const row of coverRows) {
      const at = row.findIndex((cell) => labels.includes(cellToString(cell)));
      if (at === -1) continue;
      const value = row.slice(at + 1).map((cell) => cellToString(cell)).find(Boolean);
      if (value) return value;
    }
    return "";
  };
  const document = {
    checklistNo: coverValue("Document No.") || null,
    environment: environmentFromCover(coverValue("Environment", "Test Environment")),
  };

  const current = workbook.Sheets[TEST_CASE_SHEET];
  if (current) {
    const read = readCaseSheet(current);
    // The day the client signed as verifier, in the Cover's sign-off table.
    const signedOn = signOffDate(coverRows);
    return { ...document, ...read, rows: read.rows.map((row) => ({ ...row, date: signedOn })) };
  }
  const sheet = workbook.Sheets[LEGACY_CHECKLIST_SHEET];
  if (!sheet) {
    throw badRequest(
      `This is not a UAT checklist: it has no "${TEST_CASE_SHEET}" sheet. Upload the checklist the client returned, exported from Excel › For the client.`,
    );
  }

  const [header = [], ...body] = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true });
  // Each column under its current name, else the one a checklist issued before
  // 9 Dec 2026 used: Result, Remarks, Tested By, Date. In order: a current
  // checklist also has our own "Tested By", which is not the client's.
  const column = (...names: string[]) => {
    for (const name of names) {
      const index = header.findIndex((cell) => isNamed(cell, name));
      if (index >= 0) return index;
    }
    return -1;
  };
  const columns = {
    tcId: column("TC ID"),
    result: column("Client's Result", "Result"),
    remarks: column("Client's Comment", "Remarks"),
    testedBy: column("Verified By", "Tested By"),
    date: column("Verify Date", "Date"),
  };
  if (columns.tcId < 0 || columns.result < 0) {
    throw badRequest('The checklist needs its "TC ID" and "Client\'s Result" columns');
  }
  const at = (cells: unknown[], index: number) => (index < 0 ? "" : cellToString(cells[index]));

  const rows: ClientRow[] = [];
  const problems: ClientResultsPreview["problems"] = [];
  let blank = 0;
  body.forEach((cells, index) => {
    const row = index + 2;
    const tcId = at(cells, columns.tcId);
    const result = at(cells, columns.result);
    if (!tcId && !result) return;
    if (!result) {
      blank += 1;
      return;
    }
    const status = RESULTS[result.toLowerCase()];
    if (!status) {
      problems.push({ row, tcId, reason: `Result "${result}" is not Pass, Fail or Blocked` });
      return;
    }
    if (!tcId) {
      problems.push({ row, tcId, reason: "No TC ID" });
      return;
    }
    rows.push({
      row,
      tcId,
      status,
      remarks: at(cells, columns.remarks),
      testedBy: at(cells, columns.testedBy),
      date: dateText(columns.date < 0 ? undefined : cells[columns.date]),
    });
  });

  return { ...document, rows, problems, blank };
}

/**
 * The Date row of the Cover's sign-off table, under the client's roles
 * (Tested, Verified, Approved by the client: the first three): the first one
 * filled in. The document's own Date, above the table, is the issue date.
 */
function signOffDate(coverRows: unknown[][]): string {
  const tableAt = coverRows.findIndex((row) => row.some((cell) => isNamed(cell, "Sign-Off")));
  if (tableAt === -1) return "";
  const roles = coverRows.slice(tableAt).find((row) => row.some((cell) => isNamed(cell, "Role")));
  const dates = coverRows.slice(tableAt).find((row) => row.some((cell) => isNamed(cell, "Date")));
  if (!roles || !dates) return "";
  const clientRoles = roles
    .map((cell, column) => (cellToString(cell) && !isNamed(cell, "Role") ? column : -1))
    .filter((column) => column !== -1)
    .slice(0, 3);
  for (const column of clientRoles) {
    // A merged cell's value sits in its first column.
    const value = dateText(dates[column]) || dateText(dates[column + 1]);
    if (value) return value;
  }
  return "";
}

/**
 * The Test Case sheet (uat-checklist-sheets.ts): sections and module rows
 * between the cases, the header repeated per section, and "Sign Off" over
 * Tester | Verifier. A case is the client's once they have written their
 * name under Verifier: its Status is their verdict and Comment their words.
 */
function readCaseSheet(sheet: XLSX.WorkSheet) {
  const cells = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true, defval: "" });
  // The rows start where the sheet's used range does, not always at row 1.
  const top = XLSX.utils.decode_range(sheet["!ref"] ?? "A1").s.r;
  const headerAt = cells.findIndex((row) => row.some((cell) => isNamed(cell, "Test Case ID")));
  const header = cells[headerAt] ?? [];
  const named = (row: unknown[], name: string) => row.findIndex((cell) => isNamed(cell, name));
  const columns = {
    tcId: named(header, "Test Case ID"),
    status: named(header, "Status"),
    comment: named(header, "Comment"),
    verifier: named(cells[headerAt + 1] ?? [], "Verifier"),
  };
  if (headerAt === -1 || columns.status < 0 || columns.verifier < 0) {
    throw badRequest('The checklist needs its "Test Case ID", "Status" and "Verifier" columns');
  }
  const at = (row: unknown[], index: number) => (index < 0 ? "" : cellToString(row[index]));

  const rows: ClientRow[] = [];
  const problems: ClientResultsPreview["problems"] = [];
  let blank = 0;
  cells.forEach((row, index) => {
    const tcId = at(row, columns.tcId);
    if (index <= headerAt + 1 || !tcId || isNamed(tcId, "Test Case ID")) return;
    const sheetRow = top + index + 1;
    const verifier = at(row, columns.verifier);
    if (!verifier) {
      blank += 1;
      return;
    }
    const result = at(row, columns.status);
    const status = RESULTS[result.toLowerCase()];
    if (!status) {
      problems.push({ row: sheetRow, tcId, reason: `Verified, but Status "${result || "(empty)"}" is not Passed, Failed or Blocked` });
      return;
    }
    rows.push({ row: sheetRow, tcId, status, remarks: at(row, columns.comment), testedBy: verifier, date: "" });
  });
  return { rows, problems, blank };
}

/** What importing would do, and the rows it would record, matched to cases. */
async function resolve(projectId: string, buffer: Buffer) {
  const parsed = readChecklist(buffer);

  const [cases, environment] = await Promise.all([
    prisma.testCase.findMany({
      where: {
        projectId,
        OR: [
          { tcId: { in: parsed.rows.map((row) => row.tcId), mode: "insensitive" } },
          // A sheet from before "Rename to IA codes" names cases by their former IDs.
          { formerTcIds: { hasSome: formerIdForms(parsed.rows.map((row) => row.tcId)) } },
        ],
      },
      select: { id: true, tcId: true, formerTcIds: true },
    }),
    parsed.environment
      ? prisma.runEnvironment.findFirst({
          where: { projectId, name: parsed.environment },
          select: { name: true },
        })
      : null,
  ]);
  const caseIds = new Map(cases.map((tc) => [tc.tcId.toLowerCase(), tc.id]));
  for (const tc of cases) {
    for (const former of tc.formerTcIds) if (!caseIds.has(former.toLowerCase())) caseIds.set(former.toLowerCase(), tc.id);
  }

  const problems = [...parsed.problems];
  const seen = new Set<string>();
  const matched: (ClientRow & { testCaseId: string })[] = [];
  for (const row of parsed.rows) {
    const key = row.tcId.toLowerCase();
    const testCaseId = caseIds.get(key);
    if (!testCaseId) {
      problems.push({ row: row.row, tcId: row.tcId, reason: "No test case with this TC ID in the project" });
    } else if (seen.has(key)) {
      problems.push({ row: row.row, tcId: row.tcId, reason: "This TC ID is listed twice; the first row is used" });
    } else {
      seen.add(key);
      matched.push({ ...row, testCaseId });
    }
  }
  problems.sort((a, b) => a.row - b.row);

  const count = (status: ExecutionStatus) => matched.filter((row) => row.status === status).length;
  const preview: ClientResultsPreview = {
    checklistNo: parsed.checklistNo,
    environmentName: environment?.name ?? null,
    results: { passed: count("PASSED"), failed: count("FAILED"), blocked: count("BLOCKED") },
    testers: [...new Set(matched.map((row) => row.testedBy).filter(Boolean))],
    blank: parsed.blank,
    problems,
  };
  return { preview, matched };
}

export async function previewClientResults(projectId: string, buffer: Buffer): Promise<ClientResultsPreview> {
  return (await resolve(projectId, buffer)).preview;
}

/**
 * Record the client's results, all or nothing. Each becomes the case's latest
 * result, so a client's Fail goes to the developers like any other.
 */
export async function importClientResults(
  projectId: string,
  importedById: string,
  buffer: Buffer,
): Promise<ClientResultsSummary> {
  const { preview, matched } = await resolve(projectId, buffer);

  await prisma.$transaction(async (tx) => {
    for (const row of matched) {
      await writeExecution(tx, row.testCaseId, importedById, {
        status: row.status,
        actualResult: row.remarks || null,
        comment: [
          "Client UAT",
          row.date && `tested ${row.date}`,
          preview.checklistNo && `checklist ${preview.checklistNo}`,
        ]
          .filter(Boolean)
          .join(" · "),
        environmentName: preview.environmentName,
        clientTester: row.testedBy || "Client",
        clientChecklistNo: preview.checklistNo,
      });
    }
    // A long checklist is many writes; Prisma's 5-second default is too short.
  }, { timeout: 60_000 });

  return { ...preview, recorded: matched.length };
}
