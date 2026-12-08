import type { Prisma } from "@prisma/client";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import JSZip from "jszip";
import * as XLSX from "xlsx";

import { prisma } from "@/lib/prisma";
import {
  EXECUTION_STATUSES,
  EXECUTION_STATUS_LABELS,
  FIX_STATUS_SHORT_LABELS,
  PLATFORM_LABELS,
  isClosingFixStatus,
  PRIORITIES,
  PRIORITY_LABELS,
  TEST_TYPES,
  TEST_TYPE_LABELS,
  PROJECT_STATUS_LABELS,
  type ExcelReportScope,
  type Platform,
} from "@/lib/constants";

export type { ExcelReportScope };
import { buildBreakdown } from "@/utils/stats";
import {
  withHiddenSheets,
  withListValidations,
  withSheetStyles,
} from "@/utils/xlsx-format";

/** Hidden sheet backing the Module dropdown, mirroring the import template. */
const MODULE_LIST_SHEET = "Lists";

/**
 * The results report's Test Cases sheet. No Sub-module or Platform: the
 * importer keeps a case's own when a sheet has neither column, so the sheet
 * can still be edited and imported back.
 */
const CASE_SHEET_HEADER = [
  "TC ID",
  "Module",
  "Test Case",
  "Preconditions",
  "Steps",
  "Expected Result",
  "Test Type",
  "Priority",
  "Status",
  // The latest result's actual result: what a tester saw, or for an
  // automated API case its requests and responses. Ignored on import.
  "Remarks",
];
import { clientTestedOn } from "@/utils/client-results";
import { formatDate, formatDateTime } from "@/utils/format";

import { TEST_CASE_SOURCE_LABELS, testCaseQuerySchema, type ModuleProgress } from "@wetestcase/dto";

import { getProject } from "./project.service";
import { listRunEnvironments } from "./run-environment.service";
import { buildWhere, NO_SUB_MODULE } from "./test-case.service";
import { readableVars } from "@/utils/readable-vars";

/**
 * Environment names a report can be narrowed to: the project's run
 * environments, its default first, and any others its results name — an
 * environment deleted since still has results worth reporting.
 */
export async function listReportEnvironments(projectId: string): Promise<string[]> {
  const [environments, recorded] = await Promise.all([
    listRunEnvironments(projectId),
    prisma.testExecution.findMany({
      where: { testCase: { projectId, deletedAt: null }, environmentName: { not: null } },
      select: { environmentName: true },
      distinct: ["environmentName"],
      orderBy: { environmentName: "asc" },
    }),
  ]);
  return [
    ...new Set([
      ...environments.map((env) => env.name),
      ...recorded.map((row) => row.environmentName!),
    ]),
  ];
}

/**
 * Everything both exporters need, fetched once.
 *
 * Given an environment, every case reads as its latest result *there* — Not
 * Run if it has none — so a PRO report is not coloured by UAT results. Given
 * a filter (the test case list's own), only matching cases are reported.
 * Either way the totals and module progress are counted from the cases
 * reported, so the Summary always describes the rows below it.
 */
async function loadReportData(
  projectId: string,
  options: { environment?: string; filter?: Prisma.TestCaseWhereInput } = {},
) {
  const { environment, filter } = options;
  const project = await getProject(projectId);

  const loaded = await prisma.testCase.findMany({
    where: { ...filter, projectId },
    orderBy: [
      { module: { position: "asc" } },
      { subModule: { sort: "asc", nulls: "first" } },
      { tcId: "asc" },
    ],
    include: {
      module: { select: { name: true } },
      executions: {
        ...(environment ? { where: { environmentName: environment } } : {}),
        orderBy: { executedAt: "desc" },
        take: 1,
        include: {
          tester: { select: { name: true } },
          attachments: { select: { id: true, fileName: true } },
        },
      },
    },
  });
  const testCases = environment
    ? loaded.map((tc) => ({
        ...tc,
        status: tc.executions[0]?.status ?? ("NOT_RUN" as const),
        lastExecutedAt: tc.executions[0]?.executedAt ?? null,
      }))
    : loaded;

  const counts = new Map<string, Record<string, number>>();
  const all: Record<string, number> = {};
  for (const tc of testCases) {
    const entry = counts.get(tc.moduleId) ?? {};
    entry[tc.status] = (entry[tc.status] ?? 0) + 1;
    counts.set(tc.moduleId, entry);
    all[tc.status] = (all[tc.status] ?? 0) + 1;
  }
  const moduleProgress: ModuleProgress[] = project.modules
    // A filtered report lists only the modules it has rows from.
    .filter((m) => !filter || counts.has(m.id))
    .map((m) => ({
      moduleId: m.id,
      moduleName: m.name,
      ...buildBreakdown(counts.get(m.id) ?? {}),
    }));

  return {
    project,
    environment: environment ?? null,
    projectEnvironment: project.defaultEnvironment?.name ?? project.environment,
    testCases,
    moduleProgress,
    stats: buildBreakdown(all),
  };
}

/** Filesystem-safe slug for the download filename. Keeps letter case. */
export function reportFileSlug(name: string) {
  return (
    name
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "project"
  );
}

/** The test case list's filters, as its URL carries them. */
const listFilterSchema = testCaseQuerySchema.pick({
  search: true,
  moduleId: true,
  subModule: true,
  testType: true,
  priority: true,
  status: true,
  fixStatus: true,
  platform: true,
  automated: true,
  source: true,
  createdById: true,
  requirementChanged: true,
  readyToTest: true,
  clientFeedback: true,
});

/**
 * The filter the test case list is showing, read from the same query string,
 * as a `where` — via the list's own buildWhere, so the export cannot match
 * different cases than the table — and in words for the Summary sheet.
 * Null when nothing is filtered.
 */
export async function listFilterFromQuery(projectId: string, params: URLSearchParams) {
  const query = listFilterSchema.parse(
    Object.fromEntries([...params].filter(([key, value]) => key in listFilterSchema.shape && value)),
  );
  if (Object.values(query).every((value) => !value)) return null;

  const moduleName = query.moduleId
    ? (await prisma.module.findFirst({ where: { id: query.moduleId, projectId }, select: { name: true } }))?.name
    : undefined;
  const creatorName = query.createdById
    ? (await prisma.user.findUnique({ where: { id: query.createdById }, select: { name: true } }))?.name
    : undefined;
  const labels = [
    query.search && `Search "${query.search}"`,
    query.moduleId && `Module: ${moduleName ?? "—"}`,
    query.subModule && `Sub-module: ${query.subModule === NO_SUB_MODULE ? "none" : query.subModule}`,
    query.status && `Status: ${EXECUTION_STATUS_LABELS[query.status]}`,
    query.platform && `Platform: ${PLATFORM_LABELS[query.platform]}`,
    query.automated && (query.automated === "yes" ? "Automated" : "Not automated"),
    query.testType && `Test type: ${TEST_TYPE_LABELS[query.testType]}`,
    query.priority && `Priority: ${PRIORITY_LABELS[query.priority]}`,
    query.fixStatus &&
      `Dev update: ${query.fixStatus === "NONE" ? "none" : FIX_STATUS_SHORT_LABELS[query.fixStatus]}`,
    query.source && `Source: ${TEST_CASE_SOURCE_LABELS[query.source]}`,
    query.createdById && `Created by: ${creatorName ?? "—"}`,
    query.requirementChanged && "Requirement changed",
    query.readyToTest && "Ready to test (not run yet)",
    query.clientFeedback &&
      (query.clientFeedback === "failed" ? "Client feedback: failed or blocked" : "Client feedback: from the client"),
  ].filter((label): label is string => Boolean(label));

  return { filter: buildWhere(projectId, query), labels };
}

/** `?environment=PRO` — the one environment a report's results come from. */
export function reportEnvironmentParam(request: Request): string | undefined {
  const value = new URL(request.url).searchParams.get("environment")?.trim();
  return value ? value.slice(0, 60) : undefined;
}

/** Filename stem after the project slug, by Excel export scope. */
export function excelReportFilenameSuffix(scope: ExcelReportScope) {
  switch (scope) {
    case "cases":
      return "test-case";
    case "failed":
      return "failed-blocked";
    case "summary":
    default:
      return "summary-report";
  }
}

// ---------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------

type ReportData = Awaited<ReturnType<typeof loadReportData>>;

const percent = (part: number, whole: number) =>
  `${whole > 0 ? Math.round((part / whole) * 100) : 0}%`;

/** An environment by name with its URL, e.g. "UAT (https://uat.example.com)". */
export async function describeEnvironment(projectId: string, name: string | null | undefined) {
  if (!name) return "—";
  const env = await prisma.runEnvironment.findFirst({
    where: { projectId, name },
    select: { webBaseUrl: true, adminBaseUrl: true, apiBaseUrl: true },
  });
  const url = env?.webBaseUrl ?? env?.adminBaseUrl ?? env?.apiBaseUrl;
  return url ? `${name} (${url})` : name;
}

/**
 * Document numbers for the sign-off papers, e.g. WEBILL365-TSR-20261201: the
 * test sign-off report (TSR), the UAT checklist the client fills in (UAT), and
 * the client acceptance (CAS) that cites both.
 */
export function signOffDocumentNo(
  projectName: string,
  kind: "TSR" | "UAT" | "CAS",
  date: Date,
  /** Tells apart papers of the same day, e.g. a run's code. */
  suffix?: string,
) {
  return `${reportFileSlug(projectName).toUpperCase()}-${kind}-${date.toISOString().slice(0, 10).replace(/-/g, "")}${suffix ? `-${suffix}` : ""}`;
}

/**
 * Whether testing can be signed off: the exit criteria, each met or not, and
 * the conclusion they lead to. A defect is open until it passes, or is closed
 * as Won't fix / Not a bug — those are accepted, and listed as such.
 */
function assessSignOff(testCases: ReportData["testCases"], stats: ReportData["stats"]) {
  const open = testCases.filter(
    (tc) => (tc.status === "FAILED" || tc.status === "BLOCKED") && !isClosingFixStatus(tc.fixStatus),
  );
  const openSevere = open.filter((tc) => tc.priority === "CRITICAL" || tc.priority === "HIGH");
  const accepted = testCases.filter(
    (tc) => (tc.status === "FAILED" || tc.status === "BLOCKED") && isClosingFixStatus(tc.fixStatus),
  );
  const criteria = [
    {
      name: "All test cases executed",
      met: stats.notRun === 0,
      detail: stats.notRun === 0 ? `${stats.total} of ${stats.total} executed` : `${stats.notRun} not run`,
    },
    {
      name: "No open Critical or High priority defects",
      met: openSevere.length === 0,
      detail: openSevere.length === 0 ? "None open" : `${openSevere.length} open`,
    },
    {
      name: "No other open defects",
      met: open.length === openSevere.length,
      detail:
        open.length === openSevere.length
          ? accepted.length > 0
            ? `None open · ${accepted.length} accepted (Won't fix / Not a bug)`
            : "None open"
          : `${open.length - openSevere.length} open (Medium / Low)`,
    },
  ];
  const conclusion =
    criteria[0]!.met && criteria[1]!.met
      ? criteria[2]!.met
        ? "Ready for sign-off"
        : "Ready for sign-off with conditions: open Medium / Low priority defects remain"
      : "Not ready for sign-off: exit criteria not met";

  return { criteria, conclusion, open, accepted };
}

/**
 * The Summary sheet: a test sign-off report a client keeps as the record of
 * what was tested and how it went. Labels sit in column A and values in B, so
 * each line reads on its own (and tests can look a value up by its label).
 */
async function signOffSummaryRows({
  project,
  testCases,
  moduleProgress,
  stats,
  environment,
  projectEnvironment,
  scopeLabels,
  preparedBy,
}: Pick<ReportData, "project" | "testCases" | "moduleProgress" | "stats" | "projectEnvironment"> & {
  environment?: string;
  /** The list's filter in words; empty for the whole project. */
  scopeLabels: string[];
  preparedBy?: string;
}): Promise<(string | number)[][]> {
  const now = new Date();

  const { criteria, conclusion } = assessSignOff(testCases, stats);

  const byPriority = PRIORITIES.map((priority) => {
    const cases = testCases.filter((tc) => tc.priority === priority);
    const count = (status: string) => cases.filter((tc) => tc.status === status).length;
    const passed = count("PASSED");
    const executed = cases.length - count("NOT_RUN");
    return [
      PRIORITY_LABELS[priority],
      cases.length,
      passed,
      count("FAILED"),
      count("BLOCKED"),
      count("NOT_RUN"),
      percent(passed, executed),
    ];
  }).filter((row) => row[1] !== 0);

  const totals = moduleProgress.reduce(
    (acc, m) => ({
      total: acc.total + m.total,
      passed: acc.passed + m.passed,
      failed: acc.failed + m.failed,
      blocked: acc.blocked + m.blocked,
      notRun: acc.notRun + m.notRun,
    }),
    { total: 0, passed: 0, failed: 0, blocked: 0, notRun: 0 },
  );

  return [
    ["Test Sign-off Report"],
    [],
    ["Document Information"],
    ["Document No.", signOffDocumentNo(project.name, "TSR", now)],
    ["Project", project.name],
    ["Description", project.description ?? "—"],
    ["Version Tested", project.version ?? "—"],
    ["Prepared By", preparedBy ?? "—"],
    ["Generated", formatDateTime(now)],
    [],
    ["Test Scope"],
    ["Scope", scopeLabels.length > 0 ? scopeLabels.join(", ") : "All test cases"],
    ["Modules", moduleProgress.map((m) => m.moduleName).join(", ") || "—"],
    ["Platforms", project.platforms.map((platform) => PLATFORM_LABELS[platform]).join(", ") || "—"],
    ["Test Environment", await describeEnvironment(project.id, environment ?? projectEnvironment)],
    ["Results From", environment ?? "All environments (latest result per case)"],
    ["Test Period", `${formatDate(project.startDate)} – ${formatDate(project.endDate)}`],
    [],
    ["Execution Summary"],
    ["Total Test Cases", stats.total],
    ["Passed", stats.passed],
    ["Failed", stats.failed],
    ["Blocked", stats.blocked],
    ["Not Run", stats.notRun],
    ["Executed", stats.executed],
    ["Execution %", `${stats.executionRate}%`],
    ["Pass Rate %", `${stats.passRate}%`],
    [],
    ["Results by Priority"],
    ["Priority", "Test Cases", "Passed", "Failed", "Blocked", "Not Run", "Pass Rate %"],
    ...byPriority,
    [],
    ["Module Progress"],
    ["Module", "Test Cases", "Passed", "Failed", "Blocked", "Not Run", "Execution %"],
    ...moduleProgress.map((m) => [
      m.moduleName,
      m.total,
      m.passed,
      m.failed,
      m.blocked,
      m.notRun,
      `${m.executionRate}%`,
    ]),
    [
      "Total",
      totals.total,
      totals.passed,
      totals.failed,
      totals.blocked,
      totals.notRun,
      percent(totals.total - totals.notRun, totals.total),
    ],
    [],
    ["Exit Criteria", "Result", "Detail"],
    ...criteria.map((c) => [c.name, c.met ? "Met" : "Not met", c.detail]),
    [],
    ["Conclusion", conclusion],
    [],
    ["Sign-off"],
    ["Role", "Name", "Signature", "Date"],
    ["QA Lead", "", "", ""],
    ["Product Owner", project.productOwner?.name ?? "", "", ""],
  ];
}

/**
 * Excel report scoped to the page that asked for it:
 * - `summary` — Summary only (project overview)
 * - `cases` — Summary + Test Cases (test case list)
 * - `failed` — Summary + Failed & Blocked (triage view)
 */
export async function buildExcelReport(
  projectId: string,
  scope: ExcelReportScope = "summary",
  options: {
    platforms?: Platform[];
    environment?: string;
    /** The test case list's filter: the export is what the list shows. */
    filter?: Prisma.TestCaseWhereInput;
    /** The same filter in words, for the Summary sheet. */
    filterLabels?: string[];
    /** Who exported it: the report's "Prepared by". */
    preparedBy?: string;
  } = {},
): Promise<Buffer> {
  const { platforms, environment, filter, filterLabels = [], preparedBy } = options;
  const { project, testCases, moduleProgress, stats, projectEnvironment } =
    await loadReportData(projectId, { environment, filter });

  // Narrows which rows land in the Test Cases / Failed & Blocked sheets only —
  // Summary keeps reporting whole-project numbers regardless of this filter,
  // since it is a row-selection criterion for export, not a project-wide slice.
  const rows =
    platforms && platforms.length > 0
      ? testCases.filter((tc) => platforms.includes(tc.platform))
      : testCases;

  const workbook = XLSX.utils.book_new();
  // 1-based sheet positions that hold a case table, for the styling pass below.
  const caseSheetIndexes: number[] = [];

  // --- Summary -------------------------------------------------------------
  // The document handed to the client as the record of testing: who and what,
  // the results, whether the exit criteria are met, and room to sign.
  const summaryRows = await signOffSummaryRows({
    project,
    testCases,
    moduleProgress,
    stats,
    environment,
    projectEnvironment,
    scopeLabels: filter ? filterLabels : [],
    preparedBy,
  });

  const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
  summarySheet["!cols"] = [
    { wch: 34 },
    { wch: 44 },
    { wch: 18 },
    { wch: 14 },
    { wch: 10 },
    { wch: 10 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(workbook, summarySheet, "Summary");

  if (scope === "cases") {
    // Case definition + status, and the latest result's remarks.
    const caseHeader = CASE_SHEET_HEADER;

    const caseRows = rows.map((tc) => [
      tc.tcId,
      tc.module.name,
      tc.title,
      tc.preconditions ?? "",
      tc.steps ?? "",
      tc.expectedResult ?? "",
      TEST_TYPE_LABELS[tc.testType],
      PRIORITY_LABELS[tc.priority],
      EXECUTION_STATUS_LABELS[tc.status],
      tc.executions[0]?.actualResult ?? "",
    ]);

    const caseSheet = XLSX.utils.aoa_to_sheet([caseHeader, ...caseRows]);
    caseSheet["!cols"] = [
      { wch: 16 },
      { wch: 16 },
      { wch: 44 },
      { wch: 30 },
      { wch: 44 },
      { wch: 36 },
      { wch: 12 },
      { wch: 10 },
      { wch: 10 },
      { wch: 60 },
    ];
    caseSheet["!autofilter"] = {
      ref: XLSX.utils.encode_range({
        s: { c: 0, r: 0 },
        e: { c: caseHeader.length - 1, r: caseRows.length },
      }),
    };
    XLSX.utils.book_append_sheet(workbook, caseSheet, "Test Cases");
    caseSheetIndexes.push(workbook.SheetNames.length);
  }

  if (scope === "failed") {
    const problem = rows.filter(
      (tc) => tc.status === "FAILED" || tc.status === "BLOCKED",
    );

    const problemSheet = XLSX.utils.aoa_to_sheet([
      [
        "TC ID",
        "Module",
        "Test Case",
        "Status",
        "Test Type",
        "Priority",
        "Expected Result",
        "Actual Result",
        "Tester",
        "Executed At",
      ],
      ...problem.map((tc) => {
        const latest = tc.executions[0];
        return [
          tc.tcId,
          tc.module.name,
          tc.title,
          EXECUTION_STATUS_LABELS[tc.status],
          TEST_TYPE_LABELS[tc.testType],
          PRIORITY_LABELS[tc.priority],
          tc.expectedResult ?? "",
          latest?.actualResult ?? "",
          latest?.tester.name ?? "",
          latest ? formatDateTime(latest.executedAt) : "",
        ];
      }),
    ]);
    problemSheet["!cols"] = [
      { wch: 16 },
      { wch: 16 },
      { wch: 44 },
      { wch: 10 },
      { wch: 12 },
      { wch: 10 },
      { wch: 36 },
      { wch: 40 },
      { wch: 18 },
      { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(workbook, problemSheet, "Failed & Blocked");
    caseSheetIndexes.push(workbook.SheetNames.length);
  }

  // Module names back the Module dropdown. Taken from both sources so a module
  // with no test cases still appears, and one whose progress row is missing
  // does not vanish.
  const moduleNames = [
    ...new Set(
      [
        ...moduleProgress.map((m) => m.moduleName),
        ...testCases.map((tc) => tc.module.name),
      ]
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

  const wantsModuleList = scope === "cases" && moduleNames.length > 0;
  if (wantsModuleList) {
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(moduleNames.map((name) => [name])),
      MODULE_LIST_SHEET,
    );
  }

  const buffer = XLSX.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
  }) as Buffer;

  // Same treatment as the import template: bold headers, wrapped cells so
  // multi-line Steps stay readable, and dropdowns on the columns the importer
  // recognises — an exported case list is the file people edit and send back.
  const styled = withSheetStyles(buffer, caseSheetIndexes);
  const casesIndex = scope === "cases" ? caseSheetIndexes[0] : undefined;
  if (!casesIndex) return styled;

  // The dropdown source is an implementation detail, not a sheet to read.
  const hidden = wantsModuleList
    ? withHiddenSheets(styled, [MODULE_LIST_SHEET])
    : styled;

  const header = CASE_SHEET_HEADER;

  return withListValidations(
    hidden,
    [
      ...(wantsModuleList
        ? [
            {
              column: XLSX.utils.encode_col(header.indexOf("Module")),
              range: `${MODULE_LIST_SHEET}!$A$1:$A$${moduleNames.length}`,
              errorTitle: "Unknown module",
              error:
                "Pick a module from the list, or type a new name — import will create it if needed.",
            },
          ]
        : []),
      {
        column: XLSX.utils.encode_col(header.indexOf("Test Type")),
        values: TEST_TYPES.map((type) => TEST_TYPE_LABELS[type]),
        errorTitle: "Unknown test type",
        error:
          "Pick a value from the list, or keep yours — the import maps common spellings and falls back to Functional.",
      },
      {
        column: XLSX.utils.encode_col(header.indexOf("Priority")),
        values: PRIORITIES.map((priority) => PRIORITY_LABELS[priority]),
        errorTitle: "Unknown priority",
        error:
          "Pick a value from the list, or keep yours — the import maps common spellings and falls back to Medium.",
      },
      {
        column: XLSX.utils.encode_col(header.indexOf("Status")),
        values: EXECUTION_STATUSES.map(
          (status) => EXECUTION_STATUS_LABELS[status],
        ),
        errorTitle: "Unknown status",
        error: "Pick one of Passed, Failed, Blocked or Not Run.",
      },
    ],
    casesIndex,
  );
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

const PAGE = { width: 595.28, height: 841.89 }; // A4 portrait, points
const MARGIN = 48;
const COLORS = {
  text: rgb(0.09, 0.13, 0.21),
  muted: rgb(0.42, 0.45, 0.5),
  rule: rgb(0.85, 0.87, 0.9),
  passed: rgb(0.13, 0.68, 0.35),
  failed: rgb(0.86, 0.15, 0.15),
  blocked: rgb(0.96, 0.62, 0.04),
  notRun: rgb(0.61, 0.64, 0.69),
};

/**
 * SVG donut-slice path for pdf-lib's drawSvgPath (y-down, origin at centre).
 * Angles are degrees from the top, clockwise.
 */
function donutSlicePath(
  outerR: number,
  innerR: number,
  startDeg: number,
  endDeg: number,
) {
  const sweep = endDeg - startDeg;
  if (sweep <= 0) return "";

  const rad = (deg: number) => (deg * Math.PI) / 180;
  const point = (r: number, deg: number) => {
    // 0° at top; positive clockwise in the SVG y-down space.
    const a = rad(deg - 90);
    return { x: r * Math.cos(a), y: r * Math.sin(a) };
  };

  // Full ring — a single 360° arc collapses, so draw two semicircles.
  if (sweep >= 359.9) {
    return [
      `M ${outerR} 0`,
      `A ${outerR} ${outerR} 0 1 1 ${-outerR} 0`,
      `A ${outerR} ${outerR} 0 1 1 ${outerR} 0`,
      `M ${innerR} 0`,
      `A ${innerR} ${innerR} 0 1 0 ${-innerR} 0`,
      `A ${innerR} ${innerR} 0 1 0 ${innerR} 0`,
      "Z",
    ].join(" ");
  }

  const o1 = point(outerR, startDeg);
  const o2 = point(outerR, endDeg);
  const i1 = point(innerR, startDeg);
  const i2 = point(innerR, endDeg);
  const large = sweep > 180 ? 1 : 0;

  return [
    `M ${o1.x} ${o1.y}`,
    `A ${outerR} ${outerR} 0 ${large} 1 ${o2.x} ${o2.y}`,
    `L ${i2.x} ${i2.y}`,
    `A ${innerR} ${innerR} 0 ${large} 0 ${i1.x} ${i1.y}`,
    "Z",
  ].join(" ");
}

/**
 * Minimal layout engine: tracks a cursor down the page and starts a new page
 * when a block will not fit. Enough for a report, without pulling in a heavy
 * PDF framework.
 */
class PdfWriter {
  private page: PDFPage;
  private y: number;
  readonly pages: PDFPage[] = [];

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: PDFFont,
    private readonly bold: PDFFont,
  ) {
    this.page = this.addPage();
    this.y = PAGE.height - MARGIN;
  }

  private addPage() {
    const page = this.doc.addPage([PAGE.width, PAGE.height]);
    this.pages.push(page);
    return page;
  }

  get contentWidth() {
    return PAGE.width - MARGIN * 2;
  }

  /** Ensure `height` points remain, otherwise break to a new page. */
  ensure(height: number) {
    if (this.y - height < MARGIN + 24) {
      this.page = this.addPage();
      this.y = PAGE.height - MARGIN;
    }
  }

  space(height: number) {
    this.y -= height;
  }

  private charset?: Set<number>;

  /**
   * The standard PDF fonts draw only Latin text, and pdf-lib throws on any
   * other character (Khmer, emoji…). Those become "?" rather than failing the
   * whole export.
   */
  private drawable(text: string) {
    this.charset ??= new Set([...this.font.getCharacterSet(), ...this.bold.getCharacterSet()]);
    const charset = this.charset;
    return [...text.replace(/\t/g, " ")]
      .map((char) => (charset.has(char.codePointAt(0)!) ? char : "?"))
      .join("");
  }

  /** Wrap `text` to `width` and return the lines. */
  wrap(text: string, size: number, width: number, bold = false): string[] {
    const font = bold ? this.bold : this.font;
    const paragraphs = text.split("\n").map((paragraph) => this.drawable(paragraph));
    const lines: string[] = [];

    for (const paragraph of paragraphs) {
      const words = paragraph.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        lines.push("");
        continue;
      }

      let line = "";
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, size) <= width) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);

        // A single word wider than the column: hard-break it.
        let remainder = word;
        while (font.widthOfTextAtSize(remainder, size) > width) {
          let cut = remainder.length - 1;
          while (
            cut > 1 &&
            font.widthOfTextAtSize(remainder.slice(0, cut), size) > width
          ) {
            cut -= 1;
          }
          lines.push(remainder.slice(0, cut));
          remainder = remainder.slice(cut);
        }
        line = remainder;
      }
      if (line) lines.push(line);
    }

    return lines;
  }

  text(
    value: string,
    options: {
      size?: number;
      bold?: boolean;
      color?: ReturnType<typeof rgb>;
      x?: number;
      width?: number;
      lineHeight?: number;
    } = {},
  ) {
    const size = options.size ?? 10;
    const lineHeight = options.lineHeight ?? size * 1.4;
    const x = options.x ?? MARGIN;
    const width = options.width ?? this.contentWidth;
    const lines = this.wrap(value, size, width, options.bold);

    for (const line of lines) {
      this.ensure(lineHeight);
      this.page.drawText(line, {
        x,
        y: this.y - size,
        size,
        font: options.bold ? this.bold : this.font,
        color: options.color ?? COLORS.text,
      });
      this.y -= lineHeight;
    }
  }

  /** Draw one line of text at an absolute x without advancing the cursor. */
  cell(
    value: string,
    x: number,
    options: {
      size?: number;
      bold?: boolean;
      color?: ReturnType<typeof rgb>;
      width?: number;
    } = {},
  ) {
    const size = options.size ?? 9;
    const width = options.width ?? 200;
    const [line] = this.wrap(value, size, width, options.bold);
    if (line === undefined) return;

    // Ellipsize rather than overflow into the next column.
    const font = options.bold ? this.bold : this.font;
    let shown = line;
    if (this.wrap(value, size, width, options.bold).length > 1) {
      while (
        shown.length > 1 &&
        font.widthOfTextAtSize(`${shown}…`, size) > width
      ) {
        shown = shown.slice(0, -1);
      }
      shown = `${shown}…`;
    }

    this.page.drawText(shown, {
      x,
      y: this.y - size,
      size,
      font,
      color: options.color ?? COLORS.text,
    });
  }

  rule() {
    this.ensure(10);
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: PAGE.width - MARGIN, y: this.y },
      thickness: 0.75,
      color: COLORS.rule,
    });
    this.y -= 10;
  }

  heading(value: string) {
    this.ensure(30);
    this.space(6);
    this.text(value, { size: 13, bold: true });
    this.space(2);
    this.rule();
  }

  /** Horizontal stacked bar showing the pass/fail/blocked/not-run split. */
  statusBar(
    counts: { passed: number; failed: number; blocked: number; notRun: number },
    height = 10,
  ) {
    const total =
      counts.passed + counts.failed + counts.blocked + counts.notRun;
    this.ensure(height + 8);

    if (total === 0) {
      this.page.drawRectangle({
        x: MARGIN,
        y: this.y - height,
        width: this.contentWidth,
        height,
        color: COLORS.notRun,
      });
      this.y -= height + 8;
      return;
    }

    const segments = [
      { value: counts.passed, color: COLORS.passed },
      { value: counts.failed, color: COLORS.failed },
      { value: counts.blocked, color: COLORS.blocked },
      { value: counts.notRun, color: COLORS.notRun },
    ];

    let x = MARGIN;
    for (const segment of segments) {
      if (segment.value === 0) continue;
      const width = (segment.value / total) * this.contentWidth;
      this.page.drawRectangle({
        x,
        y: this.y - height,
        width,
        height,
        color: segment.color,
      });
      x += width;
    }

    this.y -= height + 8;
  }

  /**
   * Metric tiles matching the web dashboard StatCards — label, large value,
   * optional hint — drawn as bordered cards in a single row.
   */
  statCards(
    cards: Array<{
      label: string;
      value: string;
      hint?: string;
      color?: ReturnType<typeof rgb>;
    }>,
  ) {
    const gap = 8;
    const cardHeight = 58;
    const cardWidth =
      (this.contentWidth - gap * (cards.length - 1)) / cards.length;

    this.ensure(cardHeight + 8);

    cards.forEach((card, index) => {
      const x = MARGIN + index * (cardWidth + gap);
      const top = this.y;
      const bottom = this.y - cardHeight;

      this.page.drawRectangle({
        x,
        y: bottom,
        width: cardWidth,
        height: cardHeight,
        borderColor: COLORS.rule,
        borderWidth: 1,
        color: rgb(1, 1, 1),
      });

      const padX = x + 8;
      const maxText = cardWidth - 16;
      const fit = (value: string, size: number, font: PDFFont) => {
        let shown = value;
        while (
          shown.length > 1 &&
          font.widthOfTextAtSize(shown, size) > maxText
        ) {
          shown = shown.slice(0, -1);
        }
        return shown === value ? shown : `${shown}…`;
      };

      this.page.drawText(fit(card.label.toUpperCase(), 7, this.bold), {
        x: padX,
        y: top - 14,
        size: 7,
        font: this.bold,
        color: COLORS.muted,
      });

      this.page.drawText(fit(card.value, 16, this.bold), {
        x: padX,
        y: top - 36,
        size: 16,
        font: this.bold,
        color: card.color ?? COLORS.text,
      });

      if (card.hint) {
        this.page.drawText(fit(card.hint, 7, this.font), {
          x: padX,
          y: bottom + 8,
          size: 7,
          font: this.font,
          color: COLORS.muted,
        });
      }
    });

    this.y -= cardHeight + 10;
  }

  /** Legend row that always lists Passed / Failed / Blocked / Not Run. */
  statusLegend(counts: {
    passed: number;
    failed: number;
    blocked: number;
    notRun: number;
  }) {
    const items = [
      { label: "Passed", value: counts.passed, color: COLORS.passed },
      { label: "Failed", value: counts.failed, color: COLORS.failed },
      { label: "Blocked", value: counts.blocked, color: COLORS.blocked },
      { label: "Not Run", value: counts.notRun, color: COLORS.notRun },
    ];

    this.ensure(18);
    const slot = this.contentWidth / items.length;
    const y = this.y - 10;

    items.forEach((item, index) => {
      const x = MARGIN + index * slot;
      this.page.drawRectangle({
        x,
        y: y - 1,
        width: 7,
        height: 7,
        color: item.color,
      });
      this.page.drawText(`${item.label}  ${item.value}`, {
        x: x + 11,
        y,
        size: 8,
        font: this.font,
        color: COLORS.muted,
      });
    });

    this.y -= 18;
  }

  /**
   * Donut matching the web "Execution Status" card: centre shows execution %,
   * ring is coloured by outcome, legend always includes every status.
   */
  statusDonut(stats: {
    total: number;
    executed: number;
    executionRate: number;
    passed: number;
    failed: number;
    blocked: number;
    notRun: number;
  }) {
    const chartSize = 150;
    const blockHeight = chartSize + 52;
    this.ensure(blockHeight);

    this.text(
      stats.total > 0
        ? `${stats.executed} of ${stats.total} test cases executed`
        : "No test cases yet",
      { size: 9, color: COLORS.muted },
    );
    this.space(6);

    const outerR = 58;
    const innerR = 38;
    const cx = MARGIN + this.contentWidth / 2;
    // Path origin = donut centre. SVG path y grows downward from here.
    const centerY = this.y - outerR;

    const slices = [
      { value: stats.passed, color: COLORS.passed },
      { value: stats.failed, color: COLORS.failed },
      { value: stats.blocked, color: COLORS.blocked },
      { value: stats.notRun, color: COLORS.notRun },
    ].filter((slice) => slice.value > 0);

    if (stats.total === 0 || slices.length === 0) {
      this.page.drawSvgPath(donutSlicePath(outerR, innerR, 0, 359.99), {
        x: cx,
        y: centerY,
        color: COLORS.notRun,
        borderWidth: 0,
      });
    } else {
      let angle = 0;
      for (const slice of slices) {
        const sweep = (slice.value / stats.total) * 360;
        // Tiny padding between slices, matching the web chart's paddingAngle.
        const pad = slices.length > 1 ? 1.5 : 0;
        const start = angle + pad / 2;
        const end = angle + sweep - pad / 2;
        if (end > start) {
          this.page.drawSvgPath(donutSlicePath(outerR, innerR, start, end), {
            x: cx,
            y: centerY,
            color: slice.color,
            borderWidth: 0,
          });
        }
        angle += sweep;
      }
    }

    const rate = `${Math.round(stats.executionRate)}%`;
    const rateSize = 18;
    const rateWidth = this.bold.widthOfTextAtSize(rate, rateSize);
    this.page.drawText(rate, {
      x: cx - rateWidth / 2,
      y: centerY + 2,
      size: rateSize,
      font: this.bold,
      color: COLORS.text,
    });
    const label = "Executed";
    const labelSize = 8;
    const labelWidth = this.font.widthOfTextAtSize(label, labelSize);
    this.page.drawText(label, {
      x: cx - labelWidth / 2,
      y: centerY - 12,
      size: labelSize,
      font: this.font,
      color: COLORS.muted,
    });

    this.y -= chartSize;
    this.statusLegend(stats);
  }

  advance(height: number) {
    this.y -= height;
  }

  get cursor() {
    return this.y;
  }

  /** "Label   value" lines, the labels in one muted column. */
  labelValues(rows: [string, string][], labelWidth = 130) {
    for (const [label, value] of rows) {
      const lines = this.wrap(value, 10, this.contentWidth - labelWidth);
      this.ensure(lines.length * 14);
      this.cell(label, MARGIN, { size: 9, bold: true, color: COLORS.muted, width: labelWidth - 8 });
      this.text(value, { size: 10, x: MARGIN + labelWidth, width: this.contentWidth - labelWidth });
    }
  }

  /**
   * A bordered table. Cells wrap; `blankRows` adds empty ruled rows for people
   * to write in by hand.
   */
  table(headers: string[], widths: number[], rows: string[][], blankRows = 0) {
    const pad = 4;
    const size = 9;
    const drawRow = (cells: string[], header: boolean, minHeight = 0) => {
      const wrapped = cells.map((cell, i) => this.wrap(cell, size, widths[i]! - pad * 2, header));
      const height = Math.max(minHeight, Math.max(1, ...wrapped.map((lines) => lines.length)) * 12 + pad * 2);
      this.ensure(height);
      let x = MARGIN;
      wrapped.forEach((lines, i) => {
        this.page.drawRectangle({
          x,
          y: this.y - height,
          width: widths[i]!,
          height,
          borderColor: COLORS.rule,
          borderWidth: 0.75,
          ...(header ? { color: rgb(0.95, 0.96, 0.97) } : {}),
        });
        lines.forEach((line, n) => {
          this.page.drawText(line, {
            x: x + pad,
            y: this.y - pad - size - n * 12,
            size,
            font: header ? this.bold : this.font,
            color: header ? COLORS.muted : COLORS.text,
          });
        });
        x += widths[i]!;
      });
      this.y -= height;
    };
    drawRow(headers, true);
    for (const row of rows) drawRow(row, false);
    for (let n = 0; n < blankRows; n += 1) drawRow(headers.map(() => ""), false, 24);
    this.y -= 8;
  }

  /** Empty boxes to tick by hand, one per option, on one line. */
  checkboxes(labels: string[]) {
    const box = 10;
    this.ensure(box + 10);
    let x = MARGIN;
    for (const label of labels) {
      this.page.drawRectangle({
        x,
        y: this.y - box,
        width: box,
        height: box,
        borderColor: COLORS.text,
        borderWidth: 0.75,
      });
      const shown = this.drawable(label);
      this.page.drawText(shown, { x: x + box + 5, y: this.y - box + 1, size: 10, font: this.font, color: COLORS.text });
      x += box + 5 + this.font.widthOfTextAtSize(shown, 10) + 24;
    }
    this.y -= box + 10;
  }

  /** Side-by-side signature blocks: a title, then lines to fill in by hand. */
  signatureBlocks(titles: string[]) {
    const gap = 24;
    const width = (this.contentWidth - gap * (titles.length - 1)) / titles.length;
    const fields = ["Name", "Position", "Signature", "Date"];
    const rowHeight = 30;
    this.ensure(20 + fields.length * rowHeight);
    const top = this.y;
    titles.forEach((title, i) => {
      const x = MARGIN + i * (width + gap);
      this.page.drawText(this.drawable(title), { x, y: top - 11, size: 11, font: this.bold, color: COLORS.text });
      fields.forEach((field, n) => {
        const lineY = top - 20 - (n + 1) * rowHeight + 8;
        this.page.drawText(field, { x, y: lineY + 3, size: 9, font: this.font, color: COLORS.muted });
        this.page.drawLine({
          start: { x: x + 58, y: lineY },
          end: { x: x + width, y: lineY },
          thickness: 0.75,
          color: COLORS.text,
        });
      });
    });
    this.y = top - 20 - fields.length * rowHeight - 4;
  }

  /** Stamp "Page n of m" on every page once the total is known. */
  paginate() {
    this.pages.forEach((page, index) => {
      const label = `Page ${index + 1} of ${this.pages.length}`;
      const size = 8;
      page.drawText(label, {
        x: PAGE.width - MARGIN - this.font.widthOfTextAtSize(label, size),
        y: MARGIN - 16,
        size,
        font: this.font,
        color: COLORS.muted,
      });
    });
  }
}

/**
 * PDF summary report: project meta, dashboard-style stat cards, the Execution
 * Status donut, module progress, and write-ups for any failed/blocked cases.
 */
export async function buildPdfReport(projectId: string, environment?: string): Promise<Buffer> {
  const { project, testCases, moduleProgress, stats, projectEnvironment } =
    await loadReportData(projectId, { environment });

  const doc = await PDFDocument.create();
  doc.setTitle(`${project.name} — Summary Report`);
  doc.setSubject("Test execution summary report");
  doc.setCreator("WeTestCase");

  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const w = new PdfWriter(doc, font, bold);

  // --- Header --------------------------------------------------------------
  w.text("Summary Report", { size: 20, bold: true });
  w.text(project.name, { size: 12, color: COLORS.muted });
  w.space(6);

  const meta = [
    `Version: ${project.version ?? "—"}`,
    environment
      ? `Results from: ${environment}`
      : `Environment: ${projectEnvironment ?? "—"} (results from all environments)`,
    `Status: ${PROJECT_STATUS_LABELS[project.status]}`,
    `Product owner: ${project.productOwner?.name ?? "Unassigned"}`,
    `Period: ${formatDate(project.startDate)} – ${formatDate(project.endDate)}`,
    `Generated: ${formatDateTime(new Date())}`,
  ];
  w.text(meta.join("    •    "), { size: 9, color: COLORS.muted });
  w.space(4);
  w.rule();

  // --- Statistics (mirrors the web dashboard StatCards) --------------------
  w.heading("Execution Statistics");

  w.statCards([
    {
      label: "Test cases",
      value: String(stats.total),
      hint: `${moduleProgress.length} module${moduleProgress.length === 1 ? "" : "s"}`,
    },
    {
      label: "Passed",
      value: String(stats.passed),
      color: COLORS.passed,
    },
    {
      label: "Failed",
      value: String(stats.failed),
      color: COLORS.failed,
    },
    {
      label: "Blocked",
      value: String(stats.blocked),
      color: COLORS.blocked,
    },
    {
      label: "Not run",
      value: String(stats.notRun),
      color: COLORS.notRun,
    },
    {
      label: "Execution",
      value: `${stats.executionRate}%`,
      hint: `Pass rate ${stats.passRate}%`,
    },
  ]);

  // --- Execution Status donut (matches the web card) -----------------------
  w.heading("Execution Status");
  w.statusDonut(stats);

  // --- Module progress -----------------------------------------------------
  w.heading("Module Progress");

  if (moduleProgress.length === 0) {
    w.text("No modules have been created for this project.", {
      size: 9,
      color: COLORS.muted,
    });
  } else {
    const cols = [
      MARGIN,
      MARGIN + 170,
      MARGIN + 230,
      MARGIN + 280,
      MARGIN + 330,
      MARGIN + 385,
      MARGIN + 452,
    ];
    const headers = [
      "Module",
      "Test Case",
      "Pass",
      "Fail",
      "Block",
      "Not Run",
      "Exec %",
    ];

    w.ensure(18);
    headers.forEach((label, i) => {
      w.cell(label, cols[i] ?? MARGIN, {
        size: 8,
        bold: true,
        color: COLORS.muted,
        width: i === 0 ? 160 : 55,
      });
    });
    w.advance(12);
    w.rule();

    const moduleTotals = {
      total: 0,
      passed: 0,
      failed: 0,
      blocked: 0,
      notRun: 0,
    };

    for (const mod of moduleProgress) {
      moduleTotals.total += mod.total;
      moduleTotals.passed += mod.passed;
      moduleTotals.failed += mod.failed;
      moduleTotals.blocked += mod.blocked;
      moduleTotals.notRun += mod.notRun;

      w.ensure(16);
      const values = [
        mod.moduleName,
        String(mod.total),
        String(mod.passed),
        String(mod.failed),
        String(mod.blocked),
        String(mod.notRun),
        `${mod.executionRate}%`,
      ];
      values.forEach((value, i) => {
        w.cell(value, cols[i] ?? MARGIN, {
          size: 9,
          width: i === 0 ? 160 : 55,
          bold: i === 6,
        });
      });
      w.advance(14);
    }

    // Project-wide totals so each module's Test Case can be read against the
    // full suite size at a glance.
    const executed = moduleTotals.total - moduleTotals.notRun;
    const overallExecRate =
      moduleTotals.total > 0
        ? Math.round((executed / moduleTotals.total) * 100)
        : 0;

    w.ensure(18);
    w.rule();
    const totalRow = [
      "Total",
      String(moduleTotals.total),
      String(moduleTotals.passed),
      String(moduleTotals.failed),
      String(moduleTotals.blocked),
      String(moduleTotals.notRun),
      `${overallExecRate}%`,
    ];
    totalRow.forEach((value, i) => {
      w.cell(value, cols[i] ?? MARGIN, {
        size: 9,
        width: i === 0 ? 160 : 55,
        bold: true,
      });
    });
    w.advance(14);
  }

  // Always include problem cases when the project has any — this is what QA
  // expects to see in the summary when something is still failing.
  const failed = testCases.filter((tc) => tc.status === "FAILED");
  const blocked = testCases.filter((tc) => tc.status === "BLOCKED");

  const detailSection = (
    title: string,
    cases: typeof testCases,
    accent: ReturnType<typeof rgb>,
  ) => {
    if (cases.length === 0) return;

    w.heading(`${title} (${cases.length})`);

    for (const tc of cases) {
      const latest = tc.executions[0];
      w.ensure(56);
      w.space(4);

      w.text(`${tc.tcId} — ${tc.title}`, {
        size: 10,
        bold: true,
        color: accent,
      });
      w.text(
        `Module: ${tc.module.name}${tc.subModule ? ` › ${tc.subModule}` : ""}    Platform: ${PLATFORM_LABELS[tc.platform]}    Type: ${TEST_TYPE_LABELS[tc.testType]}    Priority: ${PRIORITY_LABELS[tc.priority]}    Tester: ${latest?.tester.name ?? "—"}    Executed: ${latest ? formatDateTime(latest.executedAt) : "—"}`,
        { size: 8, color: COLORS.muted },
      );

      if (tc.expectedResult) {
        w.text("Expected result", {
          size: 8,
          bold: true,
          color: COLORS.muted,
        });
        w.text(tc.expectedResult, { size: 9 });
      }
      if (latest?.actualResult) {
        w.text("Actual result", { size: 8, bold: true, color: COLORS.muted });
        w.text(latest.actualResult, { size: 9 });
      }

      w.space(4);
      w.rule();
    }
  };

  detailSection("Failed Cases", failed, COLORS.failed);
  detailSection("Blocked Cases", blocked, COLORS.blocked);

  w.paginate();

  const bytes = await doc.save();
  return Buffer.from(bytes);
}

/**
 * Each case's latest result from the client — recorded when QA imports the
 * UAT checklist the client returned (client-results.service.ts).
 */
async function latestClientResults(testCaseIds: string[]) {
  const results = await prisma.testExecution.findMany({
    where: { testCaseId: { in: testCaseIds }, clientTester: { not: null } },
    orderBy: { executedAt: "desc" },
    distinct: ["testCaseId"],
    select: {
      testCaseId: true,
      status: true,
      actualResult: true,
      comment: true,
      clientTester: true,
      clientChecklistNo: true,
    },
  });
  return results.map((result) => ({
    ...result,
    clientTester: result.clientTester!,
    testedOn: clientTestedOn(result.comment),
  }));
}

/**
 * Each case's latest result from our own testing — the client's imported
 * results left out — in the environment the checklist is for, if any.
 */
async function latestCompanyResults(testCaseIds: string[], environment?: string) {
  return prisma.testExecution.findMany({
    where: {
      testCaseId: { in: testCaseIds },
      clientTester: null,
      ...(environment ? { environmentName: environment } : {}),
    },
    orderBy: { executedAt: "desc" },
    distinct: ["testCaseId"],
    select: {
      testCaseId: true,
      status: true,
      actualResult: true,
      executedAt: true,
      tester: { select: { name: true } },
    },
  });
}

/**
 * Client acceptance: the paper the company and the client sign when the
 * client has verified the delivery. The client tests outside the app with the
 * UAT checklist (buildUatChecklist), which is attached to this; the document
 * carries our test evidence and the open items, then both sides sign.
 */
export async function buildClientAcceptancePdf(
  projectId: string,
  options: {
    environment?: string;
    /** The test case list's filter: the delivery is what the list shows. */
    filter?: Prisma.TestCaseWhereInput;
    filterLabels?: string[];
    /** When it is issued — shared with the checklist in a client package. */
    issuedAt?: Date;
  } = {},
): Promise<Buffer> {
  const { environment, filter, filterLabels = [], issuedAt = new Date() } = options;
  const { project, testCases, moduleProgress, stats, projectEnvironment } = await loadReportData(projectId, {
    environment,
    filter,
  });
  const { conclusion, open, accepted } = assessSignOff(testCases, stats);
  const now = issuedAt;
  const blank = "_______________________________";

  const doc = await PDFDocument.create();
  doc.setTitle(`${project.name} — Client Acceptance`);
  doc.setSubject("Client acceptance sign-off");
  doc.setCreator("WeTestCase");
  const w = new PdfWriter(
    doc,
    await doc.embedFont(StandardFonts.Helvetica),
    await doc.embedFont(StandardFonts.HelveticaBold),
  );

  w.text("Client Acceptance Sign-off", { size: 20, bold: true });
  w.text(project.name, { size: 12, color: COLORS.muted });
  w.space(6);
  w.rule();
  w.labelValues([
    ["Document No.", signOffDocumentNo(project.name, "CAS", now)],
    ["Project", project.name],
    ["Version Delivered", project.version ?? "—"],
    ["Company", blank],
    ["Client", blank],
    ["Date Issued", formatDate(now)],
  ]);

  w.heading("Scope of Delivery");
  w.labelValues([
    ["Scope", filter && filterLabels.length > 0 ? filterLabels.join(", ") : "All test cases"],
    ["Modules", moduleProgress.map((m) => m.moduleName).join(", ") || "—"],
    ["Platforms", project.platforms.map((platform) => PLATFORM_LABELS[platform]).join(", ") || "—"],
    ["Test Environment", await describeEnvironment(project.id, environment ?? projectEnvironment)],
    [
      "Test Period",
      project.startDate || project.endDate
        ? `${formatDate(project.startDate)} – ${formatDate(project.endDate)}`
        : "—",
    ],
  ]);

  w.heading("Testing Evidence");
  w.statCards([
    { label: "Test cases", value: String(stats.total) },
    { label: "Passed", value: String(stats.passed), color: COLORS.passed },
    { label: "Failed", value: String(stats.failed), color: COLORS.failed },
    { label: "Blocked", value: String(stats.blocked), color: COLORS.blocked },
    { label: "Not run", value: String(stats.notRun), color: COLORS.notRun },
    { label: "Pass rate", value: `${stats.passRate}%` },
  ]);
  w.labelValues([
    ["Internal conclusion", conclusion],
    ["Reference", `Test Sign-off Report ${signOffDocumentNo(project.name, "TSR", now)}, signed by the QA Lead and the Product Owner`],
  ]);

  w.heading("Open Items");
  const items = [...open, ...accepted];
  if (items.length === 0) {
    w.text("None: no failed or blocked test cases.", { size: 10 });
  } else {
    w.text("Failed or blocked test cases the client accepts by signing, with where each stands.", {
      size: 9,
      color: COLORS.muted,
    });
    w.space(4);
    w.table(
      ["TC ID", "Test case", "Priority", "Status", "Developer update"],
      [70, 205, 60, 60, 104],
      items.map((tc) => [
        tc.tcId,
        tc.title,
        PRIORITY_LABELS[tc.priority],
        EXECUTION_STATUS_LABELS[tc.status],
        tc.fixStatus === "NONE" ? "Open" : FIX_STATUS_SHORT_LABELS[tc.fixStatus],
      ]),
    );
  }

  w.heading("Client Verification");
  // Each case's latest result from the client, once their checklist is back.
  const clientResults = await latestClientResults(testCases.map((tc) => tc.id));
  if (clientResults.length === 0) {
    w.labelValues([
      [
        "UAT Checklist",
        `${signOffDocumentNo(project.name, "UAT", now)}: ${stats.total} test case${stats.total === 1 ? "" : "s"}, completed by the client and attached to this document`,
      ],
    ]);
  } else {
    const count = (status: string) => clientResults.filter((result) => result.status === status).length;
    const checklists = [...new Set(clientResults.map((result) => result.clientChecklistNo).filter(Boolean))];
    const testers = [...new Set(clientResults.map((result) => result.clientTester))];
    w.labelValues([
      ["UAT Checklist", `${checklists.join(", ") || "—"}, completed by the client and attached to this document`],
      ["Verified by", testers.join(", ")],
      [
        "Client results",
        `${clientResults.length} of ${stats.total} test case${stats.total === 1 ? "" : "s"} verified: ${count("PASSED")} Pass, ${count("FAILED")} Fail, ${count("BLOCKED")} Blocked`,
      ],
    ]);
    const byId = new Map(testCases.map((tc) => [tc.id, tc]));
    const notPassed = clientResults.filter((result) => result.status !== "PASSED");
    if (notPassed.length > 0) {
      w.space(4);
      w.text("What the client found, and where each case stands now:", { size: 9, color: COLORS.muted });
      w.space(4);
      w.table(
        ["TC ID", "Test case", "Client result", "Client remarks", "Now"],
        [64, 160, 66, 145, 64],
        notPassed.map((result) => {
          const tc = byId.get(result.testCaseId)!;
          return [
            tc.tcId,
            tc.title,
            EXECUTION_STATUS_LABELS[result.status],
            result.actualResult ?? "",
            EXECUTION_STATUS_LABELS[tc.status],
          ];
        }),
      );
    }
  }

  w.heading("Acceptance");
  w.text(
    "By signing below, the client confirms that they have verified the delivered system within the scope above and accepts it as meeting the agreed requirements, subject to the open items listed in this document.",
    { size: 10 },
  );
  w.space(8);
  w.checkboxes(["Accepted", "Accepted with conditions", "Not accepted"]);
  w.text(`Conditions / comments: ${blank}${blank}`, { size: 10 });
  w.space(16);
  w.signatureBlocks(["For the Company", "For the Client"]);

  w.paginate();
  return Buffer.from(await doc.save());
}

/**
 * "2026-12-05" as an Excel date cell (days since 30 Dec 1899) — worked out in
 * UTC, so no time zone moves it a day. Other text stays as written.
 */
function excelDate(text: string | undefined): XLSX.CellObject | string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? "");
  if (!match) return text || undefined;
  const [, year, month, day] = match.map(Number) as [number, number, number, number];
  return { t: "n", v: (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000 };
}

/** "2026-12-05": the day a result was recorded, on this server's calendar. */
function localDay(at: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/**
 * The UAT checklist's columns: the case, our own latest result, then what the
 * client fills in (read back by client-results.service.ts).
 */
const UAT_CASE_COLUMNS = ["No.", "TC ID", "Module", "Test Case", "Preconditions", "Steps", "Expected Result"];
const UAT_COMPANY_COLUMNS = ["Status", "Actual Result", "Tested By", "Test Date"];
const UAT_CLIENT_COLUMNS = ["Client's Result", "Client's Comment", "Verified By", "Verify Date"];
const UAT_CHECKLIST_HEADER = [...UAT_CASE_COLUMNS, ...UAT_COMPANY_COLUMNS, ...UAT_CLIENT_COLUMNS];
const UAT_COMPANY_START = UAT_CASE_COLUMNS.length;
const UAT_CLIENT_START = UAT_COMPANY_START + UAT_COMPANY_COLUMNS.length;
const UAT_RESULTS = ["Pass", "Fail", "Blocked"];

/**
 * The UAT checklist: the cases the client verifies themselves, outside the
 * app, before signing the client acceptance. Excel, so they can type or pick a
 * result per case and send it back. A Cover sheet says what it is and how to
 * fill it in; the checklist follows. Covers what the test case list shows.
 */
export async function buildUatChecklist(
  projectId: string,
  options: {
    environment?: string;
    filter?: Prisma.TestCaseWhereInput;
    filterLabels?: string[];
    preparedBy?: string;
    issuedAt?: Date;
    /**
     * The completed checklist, for the client package: the client's imported
     * results filled in, under the number of the checklist they returned.
     */
    filledIn?: boolean;
  } = {},
): Promise<Buffer> {
  const { environment, filter, filterLabels = [], preparedBy, issuedAt = new Date(), filledIn = false } = options;
  const { project, testCases, moduleProgress, projectEnvironment } = await loadReportData(projectId, {
    environment,
    filter,
  });
  const now = issuedAt;
  const caseIds = testCases.map((tc) => tc.id);
  const [clientResults, companyResults] = await Promise.all([
    filledIn ? latestClientResults(caseIds) : [],
    latestCompanyResults(caseIds, environment),
  ]);
  const companyResult = new Map(companyResults.map((result) => [result.testCaseId, result]));
  const clientResult = new Map(clientResults.map((result) => [result.testCaseId, result]));
  const returnedNo = clientResults.find((result) => result.clientChecklistNo)?.clientChecklistNo;
  const resultLabel = { PASSED: "Pass", FAILED: "Fail", BLOCKED: "Blocked", NOT_RUN: "" } as const;

  const cover = XLSX.utils.aoa_to_sheet([
    ["UAT Checklist"],
    [],
    ["Document No.", returnedNo ?? signOffDocumentNo(project.name, "UAT", now)],
    ...(filledIn
      ? [["Status", `Completed by the client: ${clientResults.length} of ${testCases.length} test cases verified`]]
      : []),
    ["Project", project.name],
    ["Version Delivered", project.version ?? "—"],
    ["Test Environment", await describeEnvironment(project.id, environment ?? projectEnvironment)],
    ["Scope", filter && filterLabels.length > 0 ? filterLabels.join(", ") : "All test cases"],
    ["Modules", moduleProgress.map((m) => m.moduleName).join(", ") || "—"],
    ["Test Cases", testCases.length],
    ["Prepared By", preparedBy ?? "—"],
    ["Issued", formatDate(now)],
    [],
    ["How to fill it in"],
    ["1.", "On the test environment above, follow each case's Steps."],
    ["2.", "Compare what happens with the Expected Result."],
    ["3.", "Set Client's Result to Pass, Fail or Blocked. For Fail or Blocked, say what happened in Client's Comment."],
    ["4.", "Fill in Verified By and Verify Date, then send this file back with the client acceptance."],
    ["", "Status, Actual Result, Tested By and Test Date are our own latest result for each case, for reference: leave them as they are."],
  ]);
  cover["!cols"] = [{ wch: 20 }, { wch: 90 }];

  const checklist = XLSX.utils.aoa_to_sheet([
    UAT_CHECKLIST_HEADER,
    ...testCases.map((tc, index) => {
      const ours = companyResult.get(tc.id);
      const theirs = clientResult.get(tc.id);
      return [
        index + 1,
        tc.tcId,
        tc.subModule ? `${tc.module.name} › ${tc.subModule}` : tc.module.name,
        // For the client: plain words, not "vars.LOGIN_ID".
        readableVars(tc.title),
        readableVars(tc.preconditions) ?? "",
        readableVars(tc.steps) ?? "",
        readableVars(tc.expectedResult) ?? "",
        ours ? EXECUTION_STATUS_LABELS[ours.status] : EXECUTION_STATUS_LABELS.NOT_RUN,
        ours?.actualResult ?? "",
        ours?.tester?.name ?? "",
        ours ? excelDate(localDay(ours.executedAt)) : null,
        resultLabel[theirs?.status ?? "NOT_RUN"],
        theirs?.actualResult ?? "",
        theirs?.clientTester ?? "",
        // A real date where the client gave one (see excelDate), left empty —
        // date-formatted — for them to fill in.
        excelDate(theirs?.testedOn) ?? null,
      ];
    }),
  ]);
  checklist["!cols"] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 18 },
    { wch: 36 },
    { wch: 28 },
    { wch: 44 },
    { wch: 36 },
    { wch: 10 },
    { wch: 30 },
    { wch: 16 },
    { wch: 12 },
    { wch: 14 },
    { wch: 30 },
    { wch: 16 },
    { wch: 12 },
  ];
  checklist["!autofilter"] = {
    ref: XLSX.utils.encode_range({
      s: { c: 0, r: 0 },
      e: { c: UAT_CHECKLIST_HEADER.length - 1, r: testCases.length },
    }),
  };

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, cover, "Cover");
  XLSX.utils.book_append_sheet(workbook, checklist, "UAT Checklist");
  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;

  // Sheet 2 is the checklist: bold header, wrapped cells, Status and Client's
  // Result dropdowns, date columns that take dates, and the client's own
  // columns shaded so they see what to fill in.
  const column = (name: string) => XLSX.utils.encode_col(UAT_CHECKLIST_HEADER.indexOf(name));
  const testDate = column("Test Date");
  const verifyDate = column("Verify Date");
  const clientColumns = UAT_CLIENT_COLUMNS.map((_, index) => XLSX.utils.encode_col(UAT_CLIENT_START + index));
  return withListValidations(
    withSheetStyles(buffer, [2], { dateColumns: [testDate, verifyDate], highlightColumns: clientColumns }),
    [
      {
        column: column("Status"),
        values: EXECUTION_STATUSES.map((status) => EXECUTION_STATUS_LABELS[status]),
        errorTitle: "Unknown status",
        error: `Pick ${EXECUTION_STATUSES.map((status) => EXECUTION_STATUS_LABELS[status]).join(", ")}.`,
      },
      {
        column: testDate,
        date: { promptTitle: "Test date", prompt: "The date we tested this case." },
        errorTitle: "Not a date",
        error: "Enter the date this case was tested, e.g. 05/12/2026.",
      },
      {
        column: column("Client's Result"),
        values: UAT_RESULTS,
        errorTitle: "Unknown result",
        error: "Pick Pass, Fail or Blocked.",
      },
      {
        column: verifyDate,
        date: { promptTitle: "Verify date", prompt: "The date you verified this case." },
        errorTitle: "Not a date",
        error: "Enter the date you verified this case, e.g. 05/12/2026.",
      },
    ],
    2,
  );
}

/**
 * The client package, the final bundle once the client's results are
 * imported: the completed UAT checklist and the client acceptance to sign,
 * built together so they cover the same cases and cite the same checklist.
 */
export async function buildClientPackage(
  projectId: string,
  options: {
    environment?: string;
    filter?: Prisma.TestCaseWhereInput;
    filterLabels?: string[];
    preparedBy?: string;
  } = {},
): Promise<{ zip: Buffer; stem: string }> {
  const issuedAt = new Date();
  const project = await getProject(projectId);
  const [checklist, acceptance] = await Promise.all([
    buildUatChecklist(projectId, { ...options, issuedAt, filledIn: true }),
    buildClientAcceptancePdf(projectId, { ...options, issuedAt }),
  ]);
  const stem = `${reportFileSlug(project.name)}${options.environment ? `-${reportFileSlug(options.environment)}` : ""}`;

  const zip = new JSZip();
  zip.file(`${stem}-uat-checklist-completed.xlsx`, checklist);
  zip.file(`${stem}-client-acceptance.pdf`, acceptance);
  return {
    zip: Buffer.from(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })),
    stem,
  };
}
