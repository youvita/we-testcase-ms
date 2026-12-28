"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleDashed, CircleSlash, GitCompare, Loader2, Sparkles } from "lucide-react";

import { ResetColumnsButton, useColumnLayout, type ColumnDef } from "@/components/shared/column-layout";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SCROLL_BOX, STICKY_HEADER, Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { isJobActive, useAiJob } from "@/features/ai/use-ai-job";
import { TestCaseQuickView } from "@/features/test-cases/components/test-case-quick-view";
import { cn } from "@/lib/utils";
import {
  COVERAGE_STATUSES,
  COVERAGE_STATUS_LABELS,
  type AiJobDto,
  type CoveragePointDto,
  type CoverageStatus,
  type DocCoverageDto,
} from "@wetestcase/dto";
import { api, errorMessage } from "@/utils/api-client";
import { formatRelative } from "@/utils/format";

import type { StartAi } from "./requirements-workspace";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

type CoverageColumn = "point" | "coverage" | "testCases";

const COLUMNS: ColumnDef<CoverageColumn>[] = [
  { key: "point", label: "What the document says", fill: true },
  { key: "coverage", label: "Coverage", width: 190 },
  { key: "testCases", label: "Test cases", width: 420 },
];

const STATUS_STYLE: Record<CoverageStatus, { icon: typeof CheckCircle2; className: string }> = {
  MISSING: { icon: CircleSlash, className: "text-status-failed" },
  PARTLY: { icon: CircleDashed, className: "text-status-blocked" },
  COVERED: { icon: CheckCircle2, className: "text-status-passed" },
};

/**
 * "Test coverage": each point a document makes, and the test cases that check
 * it, opened beside the list in the quick view. The AI matches them; it is a
 * report, and changes nothing (services/ai-coverage.service.ts).
 */
export function CoverageDialog({
  projectId,
  docId,
  onClose,
  onOpenImpact,
  startAi,
}: {
  projectId: string;
  docId: string | null;
  onClose: () => void;
  /** Where the missing cases can be drafted. */
  onOpenImpact: (docId: string) => void;
  startAi: StartAi;
}) {
  return (
    <Dialog open={docId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-6xl">
        {docId && (
          <CoverageReport
            key={docId}
            projectId={projectId}
            docId={docId}
            onClose={onClose}
            onOpenImpact={() => onOpenImpact(docId)}
            startAi={startAi}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CoverageReport({
  projectId,
  docId,
  onClose,
  onOpenImpact,
  startAi,
}: {
  projectId: string;
  docId: string;
  onClose: () => void;
  onOpenImpact: () => void;
  startAi: StartAi;
}) {
  const router = useRouter();
  const [state, setState] = useState<DocCoverageDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [filter, setFilter] = useState<CoverageStatus | "ALL">("ALL");
  /** The case in the quick view, and the point it was opened from. */
  const [quick, setQuick] = useState<{ pointId: string; caseId: string } | null>(null);
  const url = `/api/requirement-docs/${docId}/coverage`;

  const load = useCallback(async () => {
    setError(null);
    try {
      setState(await api.get<DocCoverageDto>(url));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  const [job, setJob] = useAiJob(state?.job ?? null, () => void load());
  const running = isJobActive(job);
  const report = state?.report ?? null;
  const outdated = report !== null && state !== null && report.docVersion !== state.docVersion;

  const points = report?.points ?? [];
  const countOf = (status: CoverageStatus) => points.filter((point) => point.status === status).length;
  const shown = filter === "ALL" ? points : points.filter((point) => point.status === filter);
  const gaps = points.length - countOf("COVERED");
  const suggested = points.some((point) => point.status !== "COVERED" && point.suggested > 0);
  const quickPoint = points.find((point) => point.id === quick?.pointId);
  const quickItems = useMemo(() => quickPoint?.testCases ?? [], [quickPoint]);

  const layout = useColumnLayout("wtc:doc-coverage-layout", COLUMNS);

  async function check(fresh = false) {
    setStarting(true);
    await startAi(async () => {
      const started = await api.post<AiJobDto>(url, { fresh });
      setJob(started);
      return started;
    });
    setStarting(false);
  }

  const cell = (column: CoverageColumn, point: CoveragePointDto) => {
    switch (column) {
      case "point":
        return (
          <>
            {point.section && <p className="text-xs text-muted-foreground">{point.section}</p>}
            <p className="font-medium">{point.text}</p>
            {point.quote && (
              <p className="preserve-lines mt-1 border-l-2 pl-2 text-xs text-muted-foreground" title="The document's own words">
                {point.quote}
              </p>
            )}
          </>
        );
      case "coverage": {
        const { icon: Icon, className } = STATUS_STYLE[point.status];
        return (
          <>
            <span className={cn("flex items-center gap-1.5 font-medium", className)}>
              <Icon className="size-4 shrink-0" aria-hidden />
              {COVERAGE_STATUS_LABELS[point.status]}
            </span>
            {point.missing && <p className="mt-1 text-xs text-muted-foreground">Not checked: {point.missing}</p>}
            {point.status !== "COVERED" && point.suggested + point.drafted > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                Waiting for review:{" "}
                {[
                  point.suggested > 0 && plural(point.suggested, "suggestion"),
                  point.drafted > 0 && plural(point.drafted, "draft"),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </p>
            )}
          </>
        );
      }
      case "testCases":
        if (point.testCases.length === 0) return <span className="text-muted-foreground">None</span>;
        return (
          <ul className="space-y-1">
            {point.testCases.map((testCase) => (
              <li key={testCase.id}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2 rounded text-left hover:underline"
                  title="Quick view"
                  onClick={() => setQuick({ pointId: point.id, caseId: testCase.id })}
                >
                  <StatusBadge
                    status={testCase.status}
                    label={testCase.tcId}
                    showIcon={false}
                    className="shrink-0 font-mono"
                  />
                  <span className="min-w-0 flex-1">
                    {testCase.title}
                    {(!testCase.full || testCase.edited) && (
                      <span className="text-xs text-muted-foreground">
                        {!testCase.full && " · part of it"}
                        {testCase.edited && " · edited since the check"}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        );
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Test coverage</DialogTitle>
        <DialogDescription>
          {state ? `What "${state.docTitle}" asks for, and the test cases that check it. ` : ""}
          Click a test case to read it here. The AI matches them and can be wrong, so check what matters.
        </DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1 text-sm">
        {!state && !error && (
          <p className="flex items-center gap-2 py-6 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        )}
        {error && <p className="text-destructive">{error}</p>}

        {state && (
          <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/30 px-3 py-2">
            <p className="min-w-0 flex-1">
              {running ? (
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                  {job?.status === "QUEUED"
                    ? "Waiting for your earlier AI job to finish…"
                    : `Reading the document and ${plural(state.caseCount, "test case")}${job && job.progressTotal > 0 ? ` (step ${Math.min(job.progressDone + 1, job.progressTotal)} of ${job.progressTotal})` : "…"}`}
                </span>
              ) : report ? (
                <>
                  Checked against {plural(report.checked, "test case")} {formatRelative(report.finishedAt)}
                  {report.added > 0 && ` · ${plural(report.added, "test case")} added since`}
                </>
              ) : (
                <>Not checked yet. The AI lists what the document asks for and reads {plural(state.caseCount, "test case")} against it.</>
              )}
            </p>
            {!running && report && (
              <Button
                size="sm"
                variant="ghost"
                disabled={starting}
                title="Forget the earlier answers and judge every point and test case anew. The result can differ."
                onClick={() => void check(true)}
              >
                Start over
              </Button>
            )}
            {!running && (
              <Button
                size="sm"
                title={report ? "Reads only test cases added or edited since. Everything else keeps its answer." : undefined}
                variant={report && !outdated && report.added === 0 ? "outline" : "default"}
                disabled={starting}
                onClick={() => void check()}
              >
                {starting ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
                {report ? "Check again" : "Check coverage"}
              </Button>
            )}
          </div>
        )}

        {!running && job?.status === "FAILED" && job.error && (
          <p className="text-destructive">The latest check did not finish: {job.error}</p>
        )}
        {outdated && !running && (
          <p className="rounded-md border border-status-blocked/30 bg-status-blocked/5 px-3 py-2">
            This is for version {report.docVersion}; the document is now version {state.docVersion}. Check it again.
          </p>
        )}
        {state && state.pendingDrafts > 0 && (
          <p className="text-muted-foreground">
            {plural(state.pendingDrafts, "draft")} in this project {state.pendingDrafts === 1 ? "waits" : "wait"} for
            review. One suggested by this check counts here once accepted; any other, once you check again.
          </p>
        )}

        {report && points.length === 0 && (
          <p className="py-6 text-center text-muted-foreground">The AI found nothing in this document a tester could check.</p>
        )}

        {points.length > 0 && (
          <>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
              {(["ALL", ...COVERAGE_STATUSES] as const).map((status) => (
                <Button
                  key={status}
                  size="sm"
                  variant={filter === status ? "secondary" : "ghost"}
                  aria-pressed={filter === status}
                  onClick={() => setFilter(status)}
                >
                  {status === "ALL" ? `All (${points.length})` : `${COVERAGE_STATUS_LABELS[status]} (${countOf(status)})`}
                </Button>
              ))}
              <ResetColumnsButton layout={layout} className="ml-auto" />
            </div>
            <div className="overflow-hidden rounded-md border">
              <Table containerClassName={SCROLL_BOX} {...layout.tableProps}>
                {layout.colgroup}
                <TableHeader className={cn("bg-background", STICKY_HEADER)}>
                  <TableRow className={cn("hover:bg-transparent", layout.headRowClassName)}>
                    {layout.order.map((column) =>
                      layout.head(
                        column,
                        <span className="block truncate">{COLUMNS.find((c) => c.key === column)!.label}</span>,
                      ),
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((point) => (
                    <TableRow key={point.id} className="align-top">
                      {layout.order.map((column) => (
                        <TableCell key={column} {...layout.cell(column)}>
                          {cell(column, point)}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                  {shown.length === 0 && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={layout.order.length} className="py-8 text-center text-muted-foreground">
                        None.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </div>

      <DialogFooter>
        {gaps > 0 && !running && (
          <Button
            variant="outline"
            title={
              suggested
                ? "Accepting them raises the coverage; no new check is needed"
                : "Check impact suggests new test cases and updates for this document"
            }
            onClick={onOpenImpact}
          >
            <GitCompare className="mr-2 size-4" />
            {suggested ? "Review the suggestions" : "Fill the gaps with Check impact"}
          </Button>
        )}
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      </DialogFooter>

      <TestCaseQuickView
        projectId={projectId}
        items={quickItems}
        openId={quick?.caseId ?? null}
        onOpenChange={(caseId) => setQuick((current) => (current && caseId ? { ...current, caseId } : null))}
        canManage
        listLabel="for this point"
        onResolved={() => {
          void load();
          router.refresh();
        }}
      />
    </>
  );
}
