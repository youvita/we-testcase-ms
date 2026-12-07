import * as XLSX from "xlsx";

import { conflict, badRequest, notFound } from "@/lib/api";
import { PLATFORM_LABELS, PRIORITY_LABELS } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { formatDateTime } from "@/utils/format";
import { summariseFailure } from "@/utils/playwright-failure";
import { withSheetStyles } from "@/utils/xlsx-format";

import { describeEnvironment, reportFileSlug, signOffDocumentNo } from "./report.service";
import { automatedActualResult, readArtifacts } from "./test-run.service";

/**
 * The sign-off report of one automated run — a smoke test, say — as Excel:
 * what ran, against which environment, how each case went, the evidence, and
 * room to sign. Built from the run alone, so a run that does not record its
 * results on the test cases can still be signed off.
 */

/** Excel refuses a cell longer than this. */
const EXCEL_CELL_MAX = 32_767;

const ITEM_STATUS_LABELS = {
  QUEUED: "Not run",
  PASSED: "Passed",
  FAILED: "Failed",
  ERROR: "Script error",
  SKIPPED: "Skipped",
} as const;

const RUN_STATUS_LABELS = {
  QUEUED: "Queued",
  RUNNING: "Running",
  PASSED: "Passed",
  FAILED: "Failed",
  ERROR: "Did not complete",
  CANCELLED: "Cancelled",
} as const;

const clip = (text: string) =>
  text.length > EXCEL_CELL_MAX ? `${text.slice(0, EXCEL_CELL_MAX - 1)}…` : text;

function duration(ms: number | null | undefined) {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

const percent = (part: number, whole: number) =>
  whole === 0 ? "0%" : `${Math.round((part / whole) * 100)}%`;

export async function buildRunSignOffReport(
  runId: string,
  options: { preparedBy?: string } = {},
): Promise<{ buffer: Buffer; filename: string }> {
  const run = await prisma.testRun.findUnique({
    where: { id: runId },
    include: {
      createdBy: { select: { name: true } },
      project: {
        select: {
          id: true,
          name: true,
          description: true,
          version: true,
          productOwner: { select: { name: true } },
        },
      },
      items: {
        orderBy: { position: "asc" },
        include: {
          testCase: {
            select: {
              tcId: true,
              title: true,
              platform: true,
              priority: true,
              module: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (!run) throw notFound("Run");
  if (run.purpose !== "RUN") throw badRequest("Only a run can be signed off, not a script check.");
  if (run.status === "QUEUED" || run.status === "RUNNING") {
    throw conflict("The run has not finished yet.");
  }

  const { project } = run;
  const now = new Date();
  const runDate = run.startedAt ?? run.createdAt;
  const label = run.code ? `Run #${run.code}` : "Run";

  // Exploring pages is not a test case; it has nothing to sign off.
  const items = run.items.filter((item) => item.testCase);
  const count = (status: keyof typeof ITEM_STATUS_LABELS) =>
    items.filter((item) => item.status === status).length;
  const total = items.length;
  const passed = count("PASSED");
  const failed = count("FAILED");
  const errored = count("ERROR");
  const notRun = count("SKIPPED") + count("QUEUED");
  const executed = total - notRun;
  const totalMs = items.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);

  // What each case's failure reads as, and its evidence: for an API case the
  // requests and responses (credentials hidden), as its recorded result has.
  const rows = await Promise.all(
    items.map(async (item) => {
      const failure =
        item.status === "FAILED" && item.error
          ? summariseFailure(item.error, item.code).actualResult
          : item.status === "ERROR"
            ? (item.error?.split("\n")[0] ?? "The script could not run.")
            : null;
      const artifacts = readArtifacts(item.artifacts);
      const evidence =
        item.testCase!.platform === "API"
          ? await automatedActualResult("API", artifacts, failure)
          : [
              failure,
              artifacts.length > 0
                ? `Evidence files on the run page: ${artifacts.map((a) => a.fileName).join(", ")}`
                : null,
            ]
              .filter(Boolean)
              .join("\n\n") || null;
      return { item, failure, evidence };
    }),
  );

  const modules = [...new Set(items.map((item) => item.testCase!.module.name))];
  const byModule = modules.map((name) => {
    const inModule = items.filter((item) => item.testCase!.module.name === name);
    const n = (status: keyof typeof ITEM_STATUS_LABELS) =>
      inModule.filter((item) => item.status === status).length;
    return [
      name,
      inModule.length,
      n("PASSED"),
      n("FAILED"),
      n("ERROR"),
      n("SKIPPED") + n("QUEUED"),
      percent(n("PASSED"), inModule.length),
    ];
  });

  const completed = run.status === "PASSED" || run.status === "FAILED";
  const criteria = [
    {
      name: "Run completed",
      met: completed,
      detail: completed ? "Completed" : (run.error ?? RUN_STATUS_LABELS[run.status]),
    },
    {
      name: "All test cases executed",
      met: notRun === 0 && errored === 0,
      detail:
        notRun === 0 && errored === 0
          ? `${total} of ${total} executed`
          : [notRun > 0 && `${notRun} not run`, errored > 0 && `${errored} script error`]
              .filter(Boolean)
              .join(" · "),
    },
    {
      name: "All test cases passed",
      met: total > 0 && passed === total,
      detail: passed === total ? `${passed} of ${total} passed` : `${total - passed} did not pass`,
    },
  ];
  const conclusion = criteria.every((c) => c.met)
    ? "Ready for sign-off"
    : "Not ready for sign-off: exit criteria not met";

  const summaryRows: (string | number)[][] = [
    ["Test Sign-off Report — Automated Run"],
    [],
    ["Document Information"],
    ["Document No.", signOffDocumentNo(project.name, "TSR", runDate, run.code ?? undefined)],
    ["Project", project.name],
    ["Description", project.description ?? "—"],
    ["Version Tested", project.version ?? "—"],
    ["Prepared By", options.preparedBy ?? "—"],
    ["Generated", formatDateTime(now)],
    [],
    ["Test Run"],
    ["Run", label],
    ...(run.scenarioName ? [["Scenario", run.scenarioName]] : []),
    ...(run.smoke ? [["Type", "Smoke test"]] : []),
    ["Test Environment", await describeEnvironment(project.id, run.environmentName)],
    ["Started By", run.createdBy.name],
    ["Started", formatDateTime(run.startedAt ?? run.createdAt)],
    ["Finished", run.finishedAt ? formatDateTime(run.finishedAt) : "—"],
    ["Execution", run.inOrder ? "One at a time, in order" : "Side by side"],
    [
      "Platforms",
      [...new Set(items.map((item) => PLATFORM_LABELS[item.testCase!.platform]))].join(", ") || "—",
    ],
    ["Run Status", RUN_STATUS_LABELS[run.status]],
    [],
    ["Execution Summary"],
    ["Total Test Cases", total],
    ["Passed", passed],
    ["Failed", failed],
    ["Script Error", errored],
    ["Not Run", notRun],
    ["Executed", executed],
    ["Pass Rate %", percent(passed, executed)],
    ["Total Duration", duration(totalMs)],
    [],
    ["Results by Module"],
    ["Module", "Test Cases", "Passed", "Failed", "Script Error", "Not Run", "Pass Rate %"],
    ...byModule,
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

  const workbook = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet(summaryRows);
  summary["!cols"] = [{ wch: 34 }, { wch: 48 }, { wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(workbook, summary, "Summary");

  const resultsHeader = [
    "#",
    "TC ID",
    "Module",
    "Test Case",
    "Platform",
    "Priority",
    "Status",
    "Duration",
    "Finished At",
    "Failure",
  ];
  const results = XLSX.utils.aoa_to_sheet([
    resultsHeader,
    ...rows.map(({ item, failure }, index) => [
      index + 1,
      item.testCase!.tcId,
      item.testCase!.module.name,
      item.testCase!.title,
      PLATFORM_LABELS[item.testCase!.platform],
      PRIORITY_LABELS[item.testCase!.priority],
      ITEM_STATUS_LABELS[item.status],
      duration(item.durationMs),
      item.finishedAt ? formatDateTime(item.finishedAt) : "",
      failure ? clip(failure) : "",
    ]),
  ]);
  results["!cols"] = [
    { wch: 5 },
    { wch: 26 },
    { wch: 16 },
    { wch: 50 },
    { wch: 10 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 20 },
    { wch: 50 },
  ];
  results["!autofilter"] = {
    ref: XLSX.utils.encode_range({ s: { c: 0, r: 0 }, e: { c: resultsHeader.length - 1, r: rows.length } }),
  };
  XLSX.utils.book_append_sheet(workbook, results, "Results");
  const styledSheets = [2];

  const withEvidence = rows.filter((row) => row.evidence);
  if (withEvidence.length > 0) {
    const evidence = XLSX.utils.aoa_to_sheet([
      ["TC ID", "Test Case", "Status", "Evidence"],
      ...withEvidence.map(({ item, evidence }) => [
        item.testCase!.tcId,
        item.testCase!.title,
        ITEM_STATUS_LABELS[item.status],
        clip(evidence!),
      ]),
    ]);
    evidence["!cols"] = [{ wch: 26 }, { wch: 40 }, { wch: 12 }, { wch: 100 }];
    XLSX.utils.book_append_sheet(workbook, evidence, "Evidence");
    styledSheets.push(3);
  }

  const buffer = withSheetStyles(
    XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer,
    styledSheets,
  );
  // e.g. WEBILL365-BA-Report-20261207.xlsx, dated the day the run started.
  const filename = `${reportFileSlug(project.name).toUpperCase()}-Report-${runDate.toISOString().slice(0, 10).replace(/-/g, "")}.xlsx`;
  return { buffer, filename };
}
