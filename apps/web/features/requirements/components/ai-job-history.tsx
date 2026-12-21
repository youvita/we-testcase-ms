"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, ChevronDown, ChevronRight, Loader2, RotateCcw, Search, Square, X } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SCROLL_BOX, STICKY_HEADER, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ResetColumnsButton, useColumnLayout, type ColumnDef } from "@/components/shared/column-layout";
import { PaginationControls } from "@/components/shared/pagination-controls";
import { ClaudeConnectionDialog } from "@/features/ai/components/claude-connection-dialog";
import { useDebounce } from "@/hooks/use-debounce";
import { useQueryParams } from "@/hooks/use-query-params";
import { cn } from "@/lib/utils";
import type { AiJobDto, AiJobHistoryDto, AiJobOutcome, ExploreAppResult } from "@wetestcase/dto";
import { ApiError, api, errorMessage } from "@/utils/api-client";
import { isActive, outcomeOf } from "@/utils/ai-job";
import { formatDateTime, formatRelative } from "@/utils/format";
import { JobIcon, KIND_LABELS, Observations, isSubscriptionError } from "./ai-job-parts";

/**
 * The AI job history as a table: what ran, how it went, who started it, when
 * and for how long. Its filters and page live in the URL, so the server reads
 * the page asked for and a filtered view can be shared. While a job on the
 * page is running, the page refreshes itself.
 */

const POLL_MS = 4000;

type HistoryColumn = "status" | "job" | "result" | "by" | "started" | "took";

/** Resizable and movable, as every table's columns are (components/shared/column-layout). */
const COLUMNS: ColumnDef<HistoryColumn>[] = [
  { key: "status", label: "Status", width: 150 },
  { key: "job", label: "Job", width: 190 },
  { key: "result", label: "Result", fill: true },
  { key: "by", label: "Started by", width: 150 },
  { key: "started", label: "Started", width: 180 },
  { key: "took", label: "Took", width: 100 },
];

const OUTCOME_LABELS: Record<AiJobOutcome, string> = {
  ACTIVE: "Running or queued",
  SUCCEEDED: "Succeeded",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

/** "42 s", "3 min 5 s", "1 h 2 min": from when it was asked for to when it ended. */
function duration(job: AiJobDto): string {
  if (!job.finishedAt) return "—";
  const seconds = Math.max(0, Math.round((Date.parse(job.finishedAt) - Date.parse(job.createdAt)) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min${seconds % 60 ? ` ${seconds % 60} s` : ""}`;
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** What it came to, in one line. */
function resultText(job: AiJobDto): string {
  if (job.status === "QUEUED") return "Waiting for this person's earlier AI job to finish…";
  if (job.status === "RUNNING") {
    return job.progressTotal > 0 ? `Working… ${job.progressDone} / ${job.progressTotal}` : "Working…";
  }
  return (job.status === "FAILED" ? job.error : job.summary) ?? "";
}

export function AiJobHistory({
  history,
  canManage,
}: {
  history: AiJobHistoryDto;
  /** May start a failed job again or stop a running one. */
  canManage: boolean;
}) {
  const router = useRouter();
  const { get, setParams, isPending } = useQueryParams();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const afterConnect = useRef<(() => void) | null>(null);

  // The search box types freely; the URL follows once typing stops.
  const [search, setSearch] = useState(get("q"));
  const debounced = useDebounce(search);
  // Only what was typed is sent: a filter cleared or changed elsewhere stays as it is.
  const sent = useRef(debounced);
  useEffect(() => {
    if (debounced === sent.current) return;
    sent.current = debounced;
    setParams({ q: debounced.trim() });
  }, [debounced, setParams]);

  // Running jobs move on by themselves.
  const anyActive = history.jobs.some(isActive);
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, router]);

  const fixed = new Set(history.fixedIds);
  const superseded = new Set(history.supersededIds);
  const filtering = ["q", "kind", "status", "by"].some((key) => get(key) !== "");

  async function retry(job: AiJobDto) {
    const start = async () => {
      setBusy(job.id);
      try {
        await api.post<AiJobDto>(`/api/ai-jobs/${job.id}/retry`);
        toast.message("Started again — it runs in the background.");
        router.refresh();
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          afterConnect.current = () => void start();
          setConnectOpen(true);
        } else {
          toast.error(errorMessage(error));
        }
      } finally {
        setBusy(null);
      }
    };
    // The same request would only be refused again: connect first.
    if (isSubscriptionError(job.error)) {
      afterConnect.current = () => void start();
      setConnectOpen(true);
      return;
    }
    await start();
  }

  async function cancel(job: AiJobDto) {
    setBusy(job.id);
    try {
      await api.post<AiJobDto>(`/api/ai-jobs/${job.id}/cancel`);
      toast.message("The AI job was cancelled");
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const layout = useColumnLayout("wtc:ai-job-history-layout", COLUMNS, {
    leading: [36],
    trailing: canManage ? 132 : undefined,
  });
  /** Every column, the chevron and the actions included: for the expanded row. */
  const columnCount = 1 + layout.order.length + (canManage ? 1 : 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search results, errors and people"
            aria-label="Search the history"
            className="h-9 pl-8"
          />
        </div>
        <Select value={get("kind", "ALL")} onValueChange={(value) => setParams({ kind: value })}>
          <SelectTrigger className="h-9 w-48" aria-label="Job type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All jobs</SelectItem>
            {history.kinds.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {KIND_LABELS[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={get("status", "ALL")} onValueChange={(value) => setParams({ status: value })}>
          <SelectTrigger className="h-9 w-48" aria-label="Status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">Any status</SelectItem>
            {(Object.keys(OUTCOME_LABELS) as AiJobOutcome[]).map((outcome) => (
              <SelectItem key={outcome} value={outcome}>
                {OUTCOME_LABELS[outcome]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {history.people.length > 1 && (
          <Select value={get("by", "ALL")} onValueChange={(value) => setParams({ by: value })}>
            <SelectTrigger className="h-9 w-48" aria-label="Started by">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Started by anyone</SelectItem>
              {history.people.map((person) => (
                <SelectItem key={person.id} value={person.id}>
                  {person.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {filtering && (
          <Button
            variant="ghost"
            size="sm"
            className="h-9 text-muted-foreground"
            onClick={() => {
              setSearch("");
              setParams({ q: null, kind: null, status: null, by: null });
            }}
          >
            <X className="mr-1 size-3.5" />
            Clear filters
          </Button>
        )}
        {isPending && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />}
        <ResetColumnsButton layout={layout} className="ml-auto" />
      </div>

      <Card className={cn("overflow-hidden transition-opacity", isPending && "opacity-60")}>
        {history.jobs.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            {filtering ? "No AI job matches these filters." : "No AI jobs yet."}
          </p>
        ) : (
          <Table containerClassName={SCROLL_BOX} {...layout.tableProps}>
            {layout.colgroup}
            <TableHeader className={cn("bg-card", STICKY_HEADER)}>
              <TableRow className={cn("hover:bg-transparent", layout.headRowClassName)}>
                <TableHead />
                {layout.order.map((column) =>
                  layout.head(
                    column,
                    <span className="block truncate">{COLUMNS.find((c) => c.key === column)!.label}</span>,
                    column === "took" ? "text-right" : undefined,
                  ),
                )}
                {canManage && <TableHead />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.jobs.map((job) => {
                const shown = expanded.has(job.id);
                const outcome = outcomeOf(job);
                const wasFixed = fixed.has(job.id);
                const text = resultText(job);
                const canRetry = canManage && job.status === "FAILED" && !superseded.has(job.id);
                const cells: Record<HistoryColumn, React.ReactNode> = {
                  status: (
                    <>
                      <span className="flex items-center gap-2">
                        {outcome === "CANCELLED" ? (
                          <Ban className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <JobIcon status={job.status} />
                        )}
                        <span className="truncate">
                          {outcome === "ACTIVE" ? (job.status === "QUEUED" ? "Queued" : "Running") : OUTCOME_LABELS[outcome]}
                        </span>
                      </span>
                      {wasFixed && (
                        <Badge variant="outline" className="ml-6 mt-1 whitespace-nowrap text-[10px] text-status-passed">
                          Fixed later
                        </Badge>
                      )}
                    </>
                  ),
                  job: <span className="block truncate font-medium">{KIND_LABELS[job.kind]}</span>,
                  result: (
                    <span
                      className={cn(
                        "block text-muted-foreground",
                        outcome === "FAILED" && !wasFixed && "text-status-failed",
                        !shown && "line-clamp-2",
                      )}
                      title={shown ? undefined : text}
                    >
                      {text || "—"}
                    </span>
                  ),
                  by: <span className="block truncate">{job.createdBy.name}</span>,
                  started: (
                    <>
                      <span className="block truncate">{formatDateTime(job.createdAt)}</span>
                      <span className="block truncate text-xs text-muted-foreground">{formatRelative(job.createdAt)}</span>
                    </>
                  ),
                  took: <span className="block truncate text-right tabular-nums">{duration(job)}</span>,
                };
                return (
                  <Fragment key={job.id}>
                    <TableRow className="cursor-pointer align-top" aria-expanded={shown} onClick={() => toggle(job.id)}>
                      <TableCell className="pr-0">
                        {shown ? (
                          <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
                        ) : (
                          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                        )}
                      </TableCell>
                      {layout.order.map((column) => (
                        <TableCell key={column} {...layout.cell(column)}>
                          {cells[column]}
                        </TableCell>
                      ))}
                      {canManage && (
                        <TableCell className="text-right">
                          {canRetry && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7"
                              disabled={busy !== null}
                              onClick={(event) => {
                                event.stopPropagation();
                                void retry(job);
                              }}
                            >
                              {busy === job.id ? (
                                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                              ) : (
                                <RotateCcw className="mr-1.5 size-3.5" />
                              )}
                              {isSubscriptionError(job.error)
                                ? "Reconnect"
                                : outcome === "CANCELLED"
                                  ? "Start again"
                                  : "Try again"}
                            </Button>
                          )}
                          {isActive(job) && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7"
                              disabled={busy !== null}
                              title="Stop this AI job. Anything it already saved stays."
                              onClick={(event) => {
                                event.stopPropagation();
                                void cancel(job);
                              }}
                            >
                              {busy === job.id ? (
                                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                              ) : (
                                <Square className="mr-1.5 size-3.5" />
                              )}
                              Cancel
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                    {shown && (
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableCell />
                        <TableCell colSpan={columnCount - 1} className="space-y-2 py-3 text-xs">
                          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                            <dt className="text-muted-foreground">Asked for</dt>
                            <dd>{formatDateTime(job.createdAt)}</dd>
                            <dt className="text-muted-foreground">Ended</dt>
                            <dd>{job.finishedAt ? formatDateTime(job.finishedAt) : "Not yet"}</dd>
                            {job.progressTotal > 0 && (
                              <>
                                <dt className="text-muted-foreground">Progress</dt>
                                <dd>
                                  {job.progressDone} / {job.progressTotal}
                                </dd>
                              </>
                            )}
                            {wasFixed && (
                              <>
                                <dt className="text-muted-foreground">Fixed</dt>
                                <dd className="text-status-passed">A later run of the same work succeeded.</dd>
                              </>
                            )}
                            {!wasFixed && superseded.has(job.id) && (
                              <>
                                <dt className="text-muted-foreground">Started again</dt>
                                <dd>The same work was started again later.</dd>
                              </>
                            )}
                          </dl>
                          {job.status === "SUCCEEDED" && job.kind === "EXPLORE_APP" && (
                            <Observations result={job.result as ExploreAppResult | null} />
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <PaginationControls
        page={history.page}
        pageSize={history.pageSize}
        total={history.total}
        totalPages={history.totalPages}
        onPageChange={(page) => setParams({ page })}
        onPageSizeChange={(pageSize) => setParams({ pageSize })}
        disabled={isPending}
      />

      <ClaudeConnectionDialog
        open={connectOpen}
        onOpenChange={(open) => {
          setConnectOpen(open);
          if (!open) afterConnect.current = null;
        }}
        onConnected={() => {
          const next = afterConnect.current;
          afterConnect.current = null;
          next?.();
        }}
      />
    </div>
  );
}
