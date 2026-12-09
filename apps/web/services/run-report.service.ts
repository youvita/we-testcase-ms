import type { ExecutionStatus } from "@prisma/client";

import { conflict, badRequest, notFound } from "@/lib/api";
import { PLATFORM_LABELS } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { formatDateTime } from "@/utils/format";
import { summariseFailure } from "@/utils/playwright-failure";
import { readableVars } from "@/utils/readable-vars";
import { writeWorkbook } from "@/utils/xlsx-writer";

import { describeEnvironment, reportFileSlug, signOffDocumentNo } from "./report.service";
import { readApiCalls, readArtifacts } from "./test-run.service";
import { uatChecklistSheets, type UatCase } from "./uat-checklist-sheets";

/**
 * The sign-off report of one automated run — a smoke test, say — as Excel,
 * laid out as the UAT checklist is (uat-checklist-sheets.ts): a Cover with
 * the run's details and the sign-off table, its cases with their results and
 * a Verifier column, and the API cases' requests and responses as evidence.
 * Built from the run alone, so a run that does not record its results on the
 * test cases can still be signed off.
 */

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

/** A run item's outcome as a test result: a script that could not run blocked the case. */
const ITEM_RESULT = {
  QUEUED: "NOT_RUN",
  PASSED: "PASSED",
  FAILED: "FAILED",
  ERROR: "BLOCKED",
  SKIPPED: "NOT_RUN",
} as const satisfies Record<keyof typeof ITEM_STATUS_LABELS, ExecutionStatus>;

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
          version: true,
          clientName: true,
          serviceProvider: true,
        },
      },
      items: {
        orderBy: { position: "asc" },
        include: {
          testCase: {
            select: {
              tcId: true,
              title: true,
              preconditions: true,
              steps: true,
              expectedResult: true,
              testType: true,
              platform: true,
              subModule: true,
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

  // Each case as the checklist lists it, with this run's result: a failure
  // in plain words, and for an API case its calls as evidence.
  const cases: UatCase[] = await Promise.all(
    items.map(async (item) => {
      const tc = item.testCase!;
      const artifacts = readArtifacts(item.artifacts);
      const summary =
        item.status === "FAILED" && item.error
          ? summariseFailure(item.error, item.code).actualResult
          : item.status === "ERROR"
            ? (item.error?.split("\n")[0] ?? "The script could not run.")
            : null;
      const files = tc.platform !== "API" && artifacts.length > 0
        ? `Evidence files on the run page: ${artifacts.map((a) => a.fileName).join(", ")}`
        : null;
      const ran = item.status !== "QUEUED" && item.status !== "SKIPPED";
      return {
        tcId: tc.tcId,
        activity: tc.subModule ? `${tc.module.name} › ${tc.subModule}` : tc.module.name,
        scenario: readableVars(tc.title),
        description: readableVars(tc.preconditions) ?? "",
        steps: readableVars(tc.steps) ?? "",
        expected: readableVars(tc.expectedResult) ?? "",
        abnormal: tc.testType === "NEGATIVE",
        api: tc.platform === "API",
        ours: ran
          ? {
              status: ITEM_RESULT[item.status],
              actualResult: [summary, files].filter(Boolean).join("\n\n") || null,
              executedAt: item.finishedAt ?? runDate,
              tester: run.createdBy.name,
              failure: null,
              summary,
              calls: tc.platform === "API" ? await readApiCalls(artifacts) : [],
            }
          : undefined,
      };
    }),
  );

  const sheets = uatChecklistSheets(
    {
      project: project.name,
      client: project.clientName,
      serviceProvider: project.serviceProvider,
      environment: await describeEnvironment(project.id, run.environmentName),
      documentNo: signOffDocumentNo(project.name, "TSR", runDate, run.code ?? undefined),
      version: project.version,
      issuedAt: now,
      preparedBy: options.preparedBy,
      subtitle: `Test Sign-off Report - ${run.smoke ? "Smoke Test" : "Automated Run"}`,
      details: [
        ["Run", label],
        ...(run.scenarioName ? [["Scenario", run.scenarioName] as [string, string]] : []),
        ...(run.smoke ? [["Type", "Smoke test"] as [string, string]] : []),
        ["Started By", run.createdBy.name],
        ["Started", formatDateTime(run.startedAt ?? run.createdAt)],
        ["Finished", run.finishedAt ? formatDateTime(run.finishedAt) : "—"],
        ["Execution", run.inOrder ? "One at a time, in order" : "Side by side"],
        ["Platforms", [...new Set(items.map((item) => PLATFORM_LABELS[item.testCase!.platform]))].join(", ") || "—"],
        ["Run Status", RUN_STATUS_LABELS[run.status]],
        [
          "Results",
          `${total} test cases: ${passed} passed, ${failed} failed, ${errored} script error, ${notRun} not run · ` +
            `pass rate ${percent(passed, executed)} · ${duration(totalMs)}`,
        ],
        ...criteria.map((c) => [c.name, `${c.met ? "Met" : "Not met"}: ${c.detail}`] as [string, string]),
        ["Conclusion", conclusion],
      ],
    },
    cases,
  );
  const buffer = await writeWorkbook(sheets);
  // e.g. WEBILL365-BA-Report-20261207.xlsx, dated the day the run started.
  const filename = `${reportFileSlug(project.name).toUpperCase()}-Report-${runDate.toISOString().slice(0, 10).replace(/-/g, "")}.xlsx`;
  return { buffer, filename };
}
