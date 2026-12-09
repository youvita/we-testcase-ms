import type { ExecutionStatus } from "@prisma/client";
import type { ApiCall } from "@wetestcase/dto";

import { EXECUTION_STATUSES, EXECUTION_STATUS_LABELS } from "@/lib/constants";
import { bodyText } from "@/utils/api-call-result";
import { summariseFailure } from "@/utils/playwright-failure";
import { SheetBuilder, type CellStyle } from "@/utils/xlsx-writer";

/**
 * The UAT checklist's sheets, laid out as clients' own sign-off workbooks are:
 *
 * - Cover: document information and the sign-off table.
 * - Test Case: Normal then Abnormal cases, grouped by module, under a
 *   two-row header — the case, then Actual Result, Status, Comment, Test
 *   Date and Sign Off (Tester | Verifier). We fill in our latest result;
 *   Test Date and Tester are left for the tester to sign; the client verifies by writing their name under Verifier, and
 *   where they disagree changes Status and says why in Comment.
 * - Evidence: for API cases, each one's request and response, as server
 *   logs show them.
 *
 * client-results.service.ts reads the returned file back.
 */

export const TEST_CASE_SHEET = "Test Case";
export const EVIDENCE_SHEET = "Evidence";

/** The Test Case sheet's columns, 0-based. */
export const COLUMN = {
  no: 0,
  tcId: 1,
  activity: 2,
  scenario: 3,
  description: 4,
  steps: 5,
  expected: 6,
  actual: 7,
  status: 8,
  comment: 9,
  date: 10,
  tester: 11,
  verifier: 12,
} as const;
const LAST_COLUMN = COLUMN.verifier;

export type UatCase = {
  tcId: string;
  /** Module, and sub-module if any. */
  activity: string;
  scenario: string;
  description: string;
  steps: string;
  expected: string;
  /** A negative case: listed under Abnormal. */
  abnormal: boolean;
  api: boolean;
  /** Our latest result. */
  ours?: {
    status: ExecutionStatus;
    actualResult: string | null;
    executedAt: Date;
    tester: string;
    /** The automated run's failure, when it failed. */
    failure: { error: string; code: string } | null;
    /** What went wrong, already in plain words: used instead of reading `failure`. */
    summary?: string | null;
    calls: ApiCall[];
  };
  /** The client's, imported from a returned checklist (the completed copy only). */
  theirs?: { status: ExecutionStatus; remarks: string | null; tester: string };
};

export type UatCover = {
  project: string;
  client: string | null;
  serviceProvider: string | null;
  environment: string;
  documentNo: string;
  version: string | null;
  issuedAt: Date;
  preparedBy?: string;
  /** Filter labels, when the checklist covers part of the project. */
  scope?: string;
  /** "Completed by the client: 12 of 40 verified", on the completed copy. */
  completed?: string;
  /** Under the title; "User Acceptance Test - Test Cases" by default. */
  subtitle?: string;
  /** More document information, after the rest: a run's details, say. */
  details?: [string, string][];
};

// ---------------------------------------------------------------------------
// Styles, after the client's workbook
// ---------------------------------------------------------------------------

const WHITE = "FFFFFFFF";
const STYLE = {
  title: { bold: true, size: 14 },
  heading: { bold: true, size: 12 },
  bold: { bold: true },
  note: { wrap: true, valign: "top" },
  bar: { bold: true, color: WHITE, fill: "FF000000", border: "thin", valign: "center" },
  header: { bold: true, color: WHITE, fill: "FF000000", border: "medium", align: "center", valign: "center", wrap: true },
  group: { bold: true, color: WHITE, fill: "FF7E7E7E", border: "thin", valign: "center" },
  cell: { border: "thin", valign: "top", wrap: true },
  centred: { border: "thin", valign: "top", align: "center", wrap: true },
  date: { border: "thin", valign: "top", align: "center", numFmt: "dd mmm yyyy" },
  label: { bold: true, fill: "FFD9D9D9", border: "thin", valign: "center", wrap: true },
  labelCentred: { bold: true, fill: "FFD9D9D9", border: "thin", align: "center", valign: "center", wrap: true },
  evidenceGroup: { bold: true, fill: "FFB6B6B6", border: "thin" },
  evidenceLabel: { fill: "FFD8D8D8", border: "thin" },
  evidenceId: { bold: true, border: "thin", align: "center" },
  log: { border: "thin", valign: "top", wrap: true, size: 9 },
} satisfies Record<string, CellStyle>;

const STATUS_VALUES = EXECUTION_STATUSES.map((status) => EXECUTION_STATUS_LABELS[status]);

// ---------------------------------------------------------------------------
// Cover
// ---------------------------------------------------------------------------

function coverSheet(cover: UatCover, hasEvidence: boolean): SheetBuilder {
  const sheet = new SheetBuilder("Cover");
  sheet.gridLines = false;
  // A margin, labels, then ten narrow columns paired for the sign-off table.
  sheet.widths = [4, 20, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12];
  const client = cover.client || "Client";
  const provider = cover.serviceProvider || "Service Provider";

  sheet.set(1, 1, cover.project, STYLE.title);
  sheet.set(2, 1, cover.subtitle ?? "User Acceptance Test - Test Cases", STYLE.heading);
  if (cover.version) sheet.set(3, 1, `Version ${cover.version}`, STYLE.bold);

  let row = 5;
  sheet.merge(row, 1, row, 11, "Document Information", STYLE.bar);
  const info: [string, string][] = [
    ["Project", cover.project],
    ["Client", cover.client ?? ""],
    ["Service Provider", cover.serviceProvider ?? ""],
    ["Environment", cover.environment],
    ["Document No.", cover.documentNo],
    ["Document Version", cover.version ?? ""],
    ["Date", formatLongDate(cover.issuedAt)],
    ...(cover.scope ? [["Scope", cover.scope] as [string, string]] : []),
    ...(cover.preparedBy ? [["Prepared By", cover.preparedBy] as [string, string]] : []),
    ...(cover.completed ? [["Status", cover.completed] as [string, string]] : []),
    ...(cover.details ?? []),
  ];
  for (const [label, value] of info) {
    row += 1;
    sheet.set(row, 1, label, STYLE.label);
    sheet.merge(row, 2, row, 11, value, STYLE.cell);
  }

  row += 2;
  sheet.merge(row, 1, row, 11, "Sign-Off", STYLE.bar);
  row += 1;
  sheet.set(row, 1, "Role", STYLE.label);
  const roles = [
    `Tested by (${client})`,
    `Verified by (${client})`,
    `Approved by (${client})`,
    `Verified by (${provider})`,
    `Approved by (${provider})`,
  ];
  roles.forEach((role, index) => sheet.merge(row, 2 + index * 2, row, 3 + index * 2, role, STYLE.labelCentred));
  sheet.height(row, 32);
  for (const label of ["Signature", "Print Name", "Title", "Date"]) {
    row += 1;
    sheet.set(row, 1, label, STYLE.label);
    roles.forEach((_, index) => sheet.merge(row, 2 + index * 2, row, 3 + index * 2, "", STYLE.cell));
    sheet.height(row, label === "Signature" ? 45 : 20);
  }

  row += 2;
  sheet.set(row, 1, "How to verify", STYLE.heading);
  const steps = [
    "On the environment above, follow each case's Test Step Description and compare what happens with its Expected Result.",
    "Actual Result and Status are our own result for the case; Test Date and Tester are for the tester to fill in.",
    "If you agree, write your name under Verifier. If not, change Status to Failed or Blocked, say what happened in Comment, and write your name under Verifier.",
    ...(hasEvidence ? ["The Evidence sheet shows each API case's request and response."] : []),
    "Sign the Sign-Off table above and send this file back.",
  ];
  steps.forEach((text, index) => {
    row += 1;
    sheet.set(row, 1, `${index + 1}.`, { align: "right", valign: "top" });
    sheet.merge(row, 2, row, 11, text, STYLE.note);
    sheet.height(row, text.length > 110 ? 30 : 16);
  });
  return sheet;
}

// ---------------------------------------------------------------------------
// Test Case
// ---------------------------------------------------------------------------

const HEADER = [
  "No",
  "Test Case ID",
  "Test Activity",
  "Test Scenario",
  "Test Case Description",
  "Test Step Description",
  "Expected Result",
  "Actual Result",
  "Status",
  "Comment",
  "Test Date",
];

type Section = { title: string; abnormal: boolean; groups: { title: string; cases: UatCase[] }[] };

/** Normal, then Abnormal; within each, a group per Test Activity, in the cases' order. */
function sections(cases: UatCase[]): Section[] {
  const result: Section[] = [];
  for (const abnormal of [false, true]) {
    const own = cases.filter((tc) => tc.abnormal === abnormal);
    if (own.length === 0) continue;
    const groups: Section["groups"] = [];
    for (const tc of own) {
      const title = `${tc.activity} ${abnormal ? "Abnormal" : "Normal"} Test Case`;
      const group = groups.find((g) => g.title === title);
      if (group) group.cases.push(tc);
      else groups.push({ title, cases: [tc] });
    }
    result.push({ title: "", abnormal, groups });
  }
  return result.map((section, index) => ({
    ...section,
    title: `${["I", "II"][index]}. ${section.abnormal ? "Abnormal" : "Normal"} Test Case`,
  }));
}

function testCaseSheet(project: string, list: Section[], number: Map<UatCase, number>): SheetBuilder {
  const sheet = new SheetBuilder(TEST_CASE_SHEET);
  sheet.widths = [6, 15, 20, 32, 35, 44, 30, 30, 11, 26, 13, 14, 14];
  sheet.set(1, 0, `${project} - UAT Test Cases`, STYLE.title);

  const statusRows: number[] = [];
  let row = 3;
  for (const section of list) {
    sheet.set(row, 0, section.title, STYLE.heading);
    row += 2;
    // Two-row header: "Sign Off" over Tester | Verifier, the rest merged down.
    HEADER.forEach((name, col) => sheet.merge(row, col, row + 1, col, name, STYLE.header));
    sheet.merge(row, COLUMN.tester, row, COLUMN.verifier, "Sign Off", STYLE.header);
    sheet.set(row + 1, COLUMN.tester, "Tester", STYLE.header);
    sheet.set(row + 1, COLUMN.verifier, "Verifier", STYLE.header);
    sheet.height(row, 24);
    sheet.height(row + 1, 21);
    row += 2;

    for (const group of section.groups) {
      sheet.merge(row, 0, row, LAST_COLUMN, group.title, STYLE.group);
      sheet.height(row, 19.5);
      row += 1;
      for (const tc of group.cases) {
        caseRow(sheet, row, tc, number.get(tc)!);
        statusRows.push(row);
        row += 1;
      }
    }
    row += 1;
  }

  // Dropdown and date check on the case rows only, not the headers between them.
  const ranges = (col: number) => rowRanges(statusRows).map(([from, to]) => cellRange(col, from, to)).join(" ");
  if (statusRows.length) {
    sheet.validations.push(
      {
        type: "list",
        sqref: ranges(COLUMN.status),
        values: STATUS_VALUES,
        errorTitle: "Unknown status",
        error: `Pick ${STATUS_VALUES.join(", ")}.`,
      },
      {
        type: "date",
        sqref: ranges(COLUMN.date),
        promptTitle: "Test date",
        prompt: "The date this case was tested.",
        errorTitle: "Not a date",
        error: "Enter the date this case was tested, e.g. 08/12/2026.",
      },
    );
  }
  return sheet;
}

function caseRow(sheet: SheetBuilder, row: number, tc: UatCase, no: number) {
  const { ours, theirs } = tc;
  sheet.set(row, COLUMN.no, no, STYLE.centred);
  sheet.set(row, COLUMN.tcId, tc.tcId, STYLE.cell);
  sheet.set(row, COLUMN.activity, tc.activity, STYLE.cell);
  sheet.set(row, COLUMN.scenario, tc.scenario, STYLE.cell);
  sheet.set(row, COLUMN.description, tc.description, STYLE.cell);
  sheet.set(row, COLUMN.steps, tc.steps, STYLE.cell);
  sheet.set(row, COLUMN.expected, tc.expected, STYLE.cell);
  sheet.set(row, COLUMN.actual, ours ? actualResult(ours) : "", STYLE.cell);
  // The client's verdict where they gave one (the completed copy), else ours.
  sheet.set(row, COLUMN.status, EXECUTION_STATUS_LABELS[theirs?.status ?? ours?.status ?? "NOT_RUN"], STYLE.centred);
  sheet.set(row, COLUMN.comment, theirs?.remarks ?? "", STYLE.cell);
  // Left empty for whoever signs: they write the day they tested and their name.
  sheet.set(row, COLUMN.date, null, STYLE.date);
  sheet.set(row, COLUMN.tester, "", STYLE.cell);
  sheet.set(row, COLUMN.verifier, theirs?.tester ?? "", STYLE.cell);
}

/**
 * What happened, in a line or two. An API case's calls are on the Evidence
 * sheet, so here only how the last one was answered, after the failure if
 * it failed; any other case, the result as recorded.
 */
function actualResult(ours: NonNullable<UatCase["ours"]>): string {
  if (ours.calls.length === 0) return ours.actualResult ?? "";
  const failure =
    ours.summary !== undefined
      ? ours.summary
      : ours.status !== "PASSED" && ours.failure
        ? summariseFailure(ours.failure.error, ours.failure.code).actualResult
        : null;
  return [failure, answer(ours.calls.at(-1)!)].filter(Boolean).join("\n");
}

/** `_ HTTP 200, status code 200 "Success".`, as the Expected Result words it. */
export function answer(call: ApiCall): string {
  if (call.status === null) return `_ No response: ${call.statusText}`;
  const body = parseJson(call.responseBody);
  const status = isObject(body) && isObject(body.status) ? body.status : isObject(body) ? body : null;
  const code = status?.code;
  const message = status?.message;
  const parts = [`_ HTTP ${call.status}`];
  if (typeof code === "string" || typeof code === "number") {
    parts.push(`status code ${code}${typeof message === "string" && message ? ` "${message}"` : ""}`);
  }
  return `${parts.join(", ")}.`;
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/** TC IDs across a row, as many as the client's sheet has (B to M). */
const EVIDENCE_PER_ROW = 12;

function evidenceSheet(project: string, list: Section[]): SheetBuilder {
  const sheet = new SheetBuilder(EVIDENCE_SHEET);
  sheet.widths = [4, ...Array<number>(EVIDENCE_PER_ROW).fill(46)];
  sheet.set(1, 1, `Evidence for ${project} UAT Testing`, STYLE.title);

  let row = 3;
  for (const section of list) {
    const groups = section.groups
      .map((group) => ({ ...group, cases: group.cases.filter((tc) => tc.api) }))
      .filter((group) => group.cases.length > 0);
    if (groups.length === 0) continue;
    sheet.set(row, 1, section.title, STYLE.heading);
    row += 2;
    for (const group of groups) {
      const width = Math.min(EVIDENCE_PER_ROW, Math.max(3, group.cases.length));
      sheet.merge(row, 1, row, width, group.title, STYLE.evidenceGroup);
      row += 1;
      for (const [step, label, kind] of [
        ["1. Send API Request", "API Request Message (Log)", "request"],
        ["2. Receive API Response", "API Response Message (Log)", "response"],
      ] as const) {
        sheet.set(row, 1, step, STYLE.bold);
        row += 1;
        sheet.merge(row, 1, row, Math.max(2, Math.min(width, 3)), label, STYLE.evidenceLabel);
        row += 1;
        for (let start = 0; start < group.cases.length; start += EVIDENCE_PER_ROW) {
          group.cases.slice(start, start + EVIDENCE_PER_ROW).forEach((tc, index) => {
            sheet.set(row, 1 + index, tc.tcId, STYLE.evidenceId);
            const calls = tc.ours?.calls ?? [];
            // Empty, bordered, when there is nothing recorded: for pasting into.
            sheet.set(row + 1, 1 + index, calls.map(kind === "request" ? requestLog : responseLog).join("\n\n"), STYLE.log);
          });
          row += 2;
        }
        row += 1;
      }
    }
    row += 1;
  }
  return sheet;
}

const pad = (n: number, size = 2) => String(n).padStart(size, "0");

/** "2026-12-08 10:44:13,420", as server logs write it, on this server's clock. */
export function logTime(at: Date): string {
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())},${pad(at.getMilliseconds(), 3)}`
  );
}

const headerText = (headers: Record<string, string>) =>
  `{${Object.entries(headers)
    .map(([name, value]) => `${name}=${value}`)
    .join(", ")}}`;

export function requestLog(call: ApiCall): string {
  const lines = [
    call.startedAt ? logTime(new Date(call.startedAt)) : null,
    "[Request]",
    `[Url] [${call.method} ${call.url}]`,
    call.requestHeaders ? `[Header] [${headerText(call.requestHeaders)}]` : null,
    `[Body] [${bodyText(call.requestBody, true) ?? ""}]`,
  ];
  return lines.filter((line) => line !== null).join("\n");
}

export function responseLog(call: ApiCall): string {
  const at = call.startedAt ? new Date(new Date(call.startedAt).getTime() + call.durationMs) : null;
  const lines = [at ? logTime(at) : null, "[Response]", `[Url] [${call.method} ${call.url}]`];
  if (call.status === null) {
    lines.push(`No response: ${call.statusText}`);
  } else {
    if (call.responseHeaders) lines.push(`[Header] [${headerText(call.responseHeaders)}]`);
    lines.push(`[Body] [${bodyText(call.responseBody, false) ?? ""}]`);
  }
  return lines.filter((line) => line !== null).join("\n");
}

// ---------------------------------------------------------------------------

export function uatChecklistSheets(cover: UatCover, cases: UatCase[]): SheetBuilder[] {
  const list = sections(cases);
  // Numbered in the order they are listed: Normal, then Abnormal.
  const number = new Map(list.flatMap((section) => section.groups.flatMap((group) => group.cases)).map((tc, index) => [tc, index + 1]));
  const hasEvidence = cases.some((tc) => tc.api);
  return [
    coverSheet(cover, hasEvidence),
    testCaseSheet(cover.project, list, number),
    ...(hasEvidence ? [evidenceSheet(cover.project, list)] : []),
  ];
}

/** "8 December 2026". */
function formatLongDate(at: Date) {
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/** [[3, 5], [8, 8]] from rows 3, 4, 5, 8. */
function rowRanges(rows: number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const row of rows) {
    const last = ranges.at(-1);
    if (last && last[1] === row - 1) last[1] = row;
    else ranges.push([row, row]);
  }
  return ranges;
}

const colLetter = (col: number) => String.fromCharCode(65 + col);
const cellRange = (col: number, from: number, to: number) =>
  from === to ? `${colLetter(col)}${from + 1}` : `${colLetter(col)}${from + 1}:${colLetter(col)}${to + 1}`;

function parseJson(text: string | null): unknown {
  if (!text || !/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
