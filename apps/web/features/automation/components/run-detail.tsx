"use client";

import { PaginationControls } from "@/components/shared/pagination-controls";
import { useClientPagination } from "@/hooks/use-client-pagination";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Bug, ChevronDown, ChevronLeft, ChevronRight, Download, Expand, Loader2, Pencil, PlayCircle, Sparkles, Square, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { PlatformBadge } from "@/components/shared/priority-badge";
import { withBasePath } from "@/lib/base-path";
import { cn } from "@/lib/utils";
import { ClaudeConnectionDialog } from "@/features/ai/components/claude-connection-dialog";
import type { AiJobDto, ApiCall, AssistantRef, RunEnvironmentDto, TestRunDetailDto, TestRunItemDto } from "@wetestcase/dto";
import { ApiError, api, downloadFile, errorMessage } from "@/utils/api-client";
import { formatBytes, formatDateTime } from "@/utils/format";

import { RunStatusBadge, formatDuration, isRunActive } from "./run-status-badge";
import { RunPrompts } from "./run-prompts";
import { LiveView } from "./live-view";
import { QrPreviews } from "./qr-previews";
import { EnvironmentDialog } from "@/features/environments/components/environments-panel";
import { TriageCard } from "./triage-card";
import { CodeView } from "@/components/shared/code-view";
import { errorHeadline, findErrorLine } from "@/utils/error-line";
import { summariseFailure } from "@/utils/playwright-failure";
import { useAssistant } from "@/features/assistant/assistant-provider";
import { pickable } from "@/features/assistant/page-picker";
import { PickableScript } from "@/features/assistant/pickable-script";

const POLL_MS = 2500;

export function RunDetail({
  projectId,
  run: initial,
  canManage,
  focusItemId,
}: {
  projectId: string;
  run: TestRunDetailDto;
  canManage: boolean;
  /** A case's result to show: its page, opened and scrolled to. */
  focusItemId?: string;
}) {
  const router = useRouter();
  const [run, setRun] = useState(initial);
  const [cancelling, setCancelling] = useState(false);
  /** Triage jobs in flight, by run item. */
  const [triaging, setTriaging] = useState<Record<string, string>>({});
  const [connectOpen, setConnectOpen] = useState(false);
  const paging = useClientPagination(run.items);

  // Opened from a test case's history: go to that case's page and scroll to it.
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (focused || !focusItemId) return;
    const index = run.items.findIndex((item) => item.id === focusItemId);
    if (index === -1) return;
    setFocused(true);
    paging.setPage(Math.floor(index / paging.pageSize) + 1);
    requestAnimationFrame(() =>
      document.getElementById(`run-item-${focusItemId}`)?.scrollIntoView({ block: "center", behavior: "smooth" }),
    );
  }, [focused, focusItemId, run.items, paging]);
  const retryRef = useRef<(() => void) | null>(null);
  const active = isRunActive(run.status);

  const refetch = useCallback(async () => {
    setRun(await api.get<TestRunDetailDto>(`/api/test-runs/${run.id}`));
  }, [run.id]);

  // Follow the triage jobs; when one ends, reload the run for its verdict.
  const pendingJobs = Object.values(triaging).join(",");
  useEffect(() => {
    if (!pendingJobs) return;
    const timer = setInterval(async () => {
      const finished: string[] = [];
      for (const [itemId, jobId] of Object.entries(triaging)) {
        try {
          const job = await api.get<AiJobDto>(`/api/ai-jobs/${jobId}`);
          if (job.status === "SUCCEEDED" || job.status === "FAILED") {
            finished.push(itemId);
            if (job.status === "FAILED") toast.error(job.error ?? "The AI could not explain this failure");
          }
        } catch {
          // Retried on the next tick.
        }
      }
      if (finished.length) {
        setTriaging((current) => {
          const next = { ...current };
          for (const id of finished) delete next[id];
          return next;
        });
        await refetch().catch(() => undefined);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pendingJobs, triaging, refetch]);

  async function explain(itemIds: string[] | "all") {
    try {
      const jobs =
        itemIds === "all"
          ? await api.post<AiJobDto[]>(`/api/test-runs/${run.id}/triage`)
          : [await api.post<AiJobDto>(`/api/run-items/${itemIds[0]}/triage`)];
      const ids = itemIds === "all" ? unexplained.map((item) => item.id) : itemIds;
      setTriaging((current) => {
        const next = { ...current };
        jobs.forEach((job, index) => {
          const itemId = ids[index];
          if (itemId) next[itemId] = job.id;
        });
        return next;
      });
      toast.message(jobs.length === 1 ? "The AI is looking at it…" : `The AI is looking at ${jobs.length} failures…`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        retryRef.current = () => void explain(itemIds);
        setConnectOpen(true);
      } else {
        toast.error(errorMessage(error));
      }
    }
  }

  useEffect(() => setRun(initial), [initial]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(async () => {
      try {
        const next = await api.get<TestRunDetailDto>(`/api/test-runs/${run.id}`);
        setRun(next);
        // Finished: refresh the server render too, so links and stats settle.
        if (!isRunActive(next.status)) router.refresh();
      } catch {
        // Retried on the next tick.
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [active, run.id, router]);

  async function handleCancel() {
    setCancelling(true);
    try {
      await api.post(`/api/test-runs/${run.id}/cancel`);
      toast.message("Stopping the run…");
      setRun(await api.get<TestRunDetailDto>(`/api/test-runs/${run.id}`));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setCancelling(false);
    }
  }

  const done = run.items.filter((item) => item.status !== "QUEUED").length;
  const unexplained = run.items.filter(
    (item) => (item.status === "FAILED" || item.status === "ERROR") && !item.triage && !triaging[item.id],
  );

  return (
    <div className="space-y-4">
      {/* A script waiting for a value only a person has, like an SMS code. */}
      {active && <RunPrompts runId={run.id} canAnswer={canManage} />}
      <Card data-tour="run-summary">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <RunStatusBadge status={run.status} />
              <span>
                <span className="text-status-passed">{run.passed} passed</span>
                {run.failed > 0 && <span className="text-status-failed"> · {run.failed} failed</span>}
                {run.errored > 0 && <span className="text-status-blocked"> · {run.errored} script error</span>}
                {run.skipped > 0 && <span className="text-muted-foreground"> · {run.skipped} skipped</span>}
              </span>
              <span className="text-muted-foreground">
                {run.scenarioName && `${run.scenarioName} · `}
                {run.environmentName} · by {run.createdBy.name} · {formatDateTime(run.createdAt)}
                {!run.recordResults && " · results not recorded"}
                {run.setupTcId &&
                  (run.signInOnce
                    ? ` · signed in once with ${run.setupTcId}, shared by every case`
                    : ` · signed in with ${run.setupTcId} before each case`)}
                {run.inOrder && " · one at a time, in order"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!active && run.purpose === "RUN" && <SignOffReportButton runId={run.id} />}
              {canManage && run.environmentId && (
                <EditRunEnvironmentButton projectId={projectId} environmentId={run.environmentId} />
              )}
            </div>
            {canManage && !active && unexplained.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => void explain("all")}>
                <Sparkles className="mr-2 size-4" />
                Explain {unexplained.length} failure{unexplained.length === 1 ? "" : "s"} with AI
              </Button>
            )}
            {canManage && active && (
              <Button
                size="sm"
                variant="outline"
                disabled={cancelling || run.cancelRequested}
                onClick={() => void handleCancel()}
              >
                {cancelling ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Square className="mr-2 size-4" />}
                {run.cancelRequested ? "Stopping…" : "Cancel run"}
              </Button>
            )}
          </div>

          {active && (
            <div className="flex items-center gap-3">
              <Progress value={(done / Math.max(1, run.total)) * 100} className="h-1.5" />
              <span className="shrink-0 text-xs text-muted-foreground">
                {run.status === "QUEUED" ? "Waiting for the runner…" : `${done} / ${run.total}`}
              </span>
            </div>
          )}

          {run.liveView && run.status === "RUNNING" && (
            <div data-tour="run-live">
            <LiveView
              runId={run.id}
              labels={Object.fromEntries(
                run.items.map((item) => [
                  item.id,
                  item.testCase ? `${item.testCase.tcId} ${item.testCase.title}` : "Exploring pages",
                ]),
              )}
            />
            </div>
          )}

          {run.error && (
            <p className="preserve-lines rounded-md bg-status-blocked/10 px-3 py-2 text-sm text-status-blocked">
              {run.error}
            </p>
          )}
        </CardContent>
      </Card>

      {/* No height cap: an opened result (screenshots, the script) is tall,
          and a box scrolling inside a scrolling list cut its bottom off.
          The page scrolls; paging keeps the list short. */}
      <Card data-tour="run-results" className="overflow-hidden">
        <CardContent className="divide-y p-0">
          {paging.pageItems.map((item) => (
            <RunItemRow
              key={item.id}
              projectId={projectId}
              environment={run.environmentId ? { id: run.environmentId, name: run.environmentName } : null}
              item={item}
              canManage={canManage}
              triaging={Boolean(triaging[item.id])}
              canRecord={canManage && run.recordResults && run.purpose === "RUN"}
              onRecorded={async () => {
                await refetch().catch(() => undefined);
                router.refresh();
              }}
              focused={item.id === focusItemId}
            />
          ))}
        </CardContent>
      </Card>

      {run.items.length > 0 && (
        <PaginationControls
          page={paging.page}
          pageSize={paging.pageSize}
          total={paging.total}
          totalPages={paging.totalPages}
          onPageChange={paging.setPage}
          onPageSizeChange={paging.setPageSize}
        />
      )}

      <ClaudeConnectionDialog
        open={connectOpen}
        onOpenChange={(open) => {
          setConnectOpen(open);
          if (!open) retryRef.current = null;
        }}
        onConnected={() => {
          const retry = retryRef.current;
          retryRef.current = null;
          retry?.();
        }}
      />
    </div>
  );
}

function RunItemRow({
  projectId,
  environment,
  item,
  canManage,
  triaging,
  canRecord,
  onRecorded,
  focused = false,
}: {
  projectId: string;
  environment: { id: string; name: string } | null;
  item: TestRunItemDto;
  canManage: boolean;
  triaging: boolean;
  /** Whether QA may record a draft's failure on the case: a run that records. */
  canRecord: boolean;
  onRecorded: () => Promise<void>;
  /** The case someone came here from: open and marked. */
  focused?: boolean;
}) {
  const [recording, setRecording] = useState(false);
  const { ask } = useAssistant();
  /**
   * Something of this result to ask AI about: picked on the page while the
   * panel is open (as in WePlanner), or sent by a button.
   */
  const refFor = (
    what: Omit<Extract<AssistantRef, { kind: "run-item" }>, "kind" | "itemId" | "label"> & { label: string },
  ): AssistantRef | null =>
    item.testCase
      ? { kind: "run-item", itemId: item.id, ...what, label: `${item.testCase.tcId} · ${what.label}` }
      : null;
  const askAbout = (what: Parameters<typeof refFor>[0]) => {
    const ref = refFor(what);
    if (ref) ask(ref);
  };
  async function recordFailure() {
    setRecording(true);
    try {
      await api.post(`/api/run-items/${item.id}/record`);
      toast.success("Recorded as failed on the test case — the script is verified now");
      await onRecorded();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setRecording(false);
    }
  }
  // Failures open by default — they are what someone came to look at.
  const [open, setOpen] = useState(focused || item.status === "FAILED" || item.status === "ERROR");
  const artifactUrl = (index: number) => withBasePath(`/api/run-items/${item.id}/artifacts/${index}`);
  // An exploration visits pages before any case exists for them.
  const testCase = item.testCase;
  const caseLabel = testCase?.tcId ?? "Explore";
  const failingLine =
    item.status === "FAILED" || item.status === "ERROR" ? findErrorLine(item.code, item.error) : null;
  const screenshots = item.artifacts.filter((a) => a.kind === "screenshot");
  const video = item.artifacts.find((a) => a.kind === "video");
  const trace = item.artifacts.find((a) => a.kind === "trace");
  const apiCalls = item.artifacts.find((a) => a.kind === "requests");
  const plainFailure = useMemo(
    () => (item.status === "FAILED" && item.error ? summariseFailure(item.error, item.code ?? "").actualResult : null),
    [item.status, item.error, item.code],
  );
  // The screenshot of the failure: the runner's marked one ("Where it
  // failed", the element boxed in red), or else the last ("End of test").
  const failed = item.status === "FAILED" || item.status === "ERROR";
  const markedShot = screenshots.find((shot) => screenshotLabel(shot.fileName) === MARKED_SHOT) ?? null;
  const failureShot = failed ? (markedShot ?? screenshots.at(-1) ?? null) : null;
  const otherShots = screenshots.filter((shot) => shot !== failureShot);
  // Every screenshot, the failure's first, for the viewer.
  const gallery = [
    ...(failureShot
      ? [{ url: artifactUrl(failureShot.index), label: markedShot ? "Where it failed" : "Screen when it failed" }]
      : []),
    ...otherShots.map((shot) => ({ url: artifactUrl(shot.index), label: screenshotLabel(shot.fileName) })),
  ];
  const [viewing, setViewing] = useState<number | null>(null);
  const hasDetail = Boolean(item.error || item.log || item.artifacts.length || item.code);

  return (
    <div id={`run-item-${item.id}`} className={cn("scroll-mt-24 px-4 py-3", focused && "bg-primary/5 ring-1 ring-inset ring-primary/30")}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          disabled={!hasDetail}
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0 font-mono text-xs">{caseLabel}</span>
          <span className="truncate text-sm">{testCase?.title ?? "Pages the AI looked at"}</span>
        </button>
        {testCase && (
          <Link
            href={`/projects/${projectId}/test-cases/${testCase.id}`}
            className="shrink-0 text-xs text-primary hover:underline"
          >
            Open test case
          </Link>
        )}
        <PlatformBadge platform={testCase?.platform ?? "WEB"} />
        <span className="w-16 shrink-0 text-right text-xs text-muted-foreground">
          {formatDuration(item.durationMs)}
        </span>
        <RunStatusBadge status={item.status} className="w-24 justify-center" />
      </div>

      {open && (
        <div className="mt-3 space-y-3 pl-6 text-sm">
          {(item.status === "FAILED" || item.status === "ERROR") && (
            <OutcomeCard
              failed={item.status === "FAILED"}
              summary={plainFailure ?? (item.error ? errorHeadline(item.error) : null)}
              shot={failureShot ? gallery[0]! : null}
              onOpenShot={() => setViewing(0)}
              caseLabel={caseLabel}
              recorded={Boolean(item.executionId)}
              awaitingDecision={item.status === "FAILED" && item.draft && !item.executionId}
              canRecord={canRecord && Boolean(testCase)}
              recording={recording}
              onRecord={() => void recordFailure()}
              triaging={triaging}
              pickResult={refFor({ label: "failed result", focus: "result" })}
              pickShot={
                failureShot
                  ? refFor({ label: gallery[0]!.label.toLowerCase(), focus: "screenshot", shot: failureShot.index })
                  : null
              }
            />
          )}

          {item.triage && testCase && (
            <TriageCard
              triage={item.triage}
              projectId={projectId}
              testCase={testCase}
              ranCode={item.code}
              currentCode={item.currentCode}
              environment={environment}
              canManage={canManage}
            />
          )}

          {item.failedRequests.length > 0 && (
            <div className="rounded-md border">
              <p className="border-b bg-muted/40 px-3 py-1.5 text-xs font-medium">
                Requests that went wrong ({item.failedRequests.length})
              </p>
              <ul className="max-h-48 divide-y overflow-auto font-mono text-xs">
                {item.failedRequests.map((request, index) => (
                  <li key={index} className="flex gap-3 px-3 py-1.5">
                    <span
                      className={cn(
                        "w-12 shrink-0 font-semibold",
                        request.status && request.status < 500 ? "text-status-blocked" : "text-status-failed",
                      )}
                    >
                      {request.status ?? "—"}
                    </span>
                    <span className="w-12 shrink-0 text-muted-foreground">{request.method}</span>
                    <span className="min-w-0 flex-1 truncate" title={request.url}>{request.url}</span>
                    <span className="shrink-0 text-muted-foreground">{request.statusText}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {apiCalls && <ApiCallsList url={artifactUrl(apiCalls.index)} />}

          {/* The failure's own screenshot is in the card above; the rest here. */}
          <ScreenshotViewer
            shots={gallery}
            index={viewing}
            caseLabel={caseLabel}
            onIndexChange={setViewing}
          />
          {(otherShots.length > 0 || video) && (
            <div className="space-y-2">
              {otherShots.length > 0 && (
                <div className="flex flex-wrap gap-3">
                  {otherShots.map((shot, index) => (
                    <Screenshot
                      key={shot.index}
                      url={artifactUrl(shot.index)}
                      label={screenshotLabel(shot.fileName)}
                      caseLabel={caseLabel}
                      onOpen={() => setViewing(index + (failureShot ? 1 : 0))}
                      pick={refFor({ label: `screenshot “${screenshotLabel(shot.fileName)}”`, focus: "screenshot", shot: shot.index })}
                    />
                  ))}
                </div>
              )}
              {video && (
                <Recording
                  url={artifactUrl(video.index)}
                  poster={screenshots.length ? artifactUrl(screenshots.at(-1)!.index) : undefined}
                />
              )}
            </div>
          )}

          <div className="space-y-2 border-t pt-3">
            <p className="text-xs font-medium text-muted-foreground">Technical details</p>
            {item.error && (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">Error log</summary>
                <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs">
                  {item.error}
                </pre>
              </details>
            )}
          <div className="flex flex-wrap items-center gap-2">
            {trace && (
              <Button size="sm" variant="outline" asChild>
                <a href={artifactUrl(trace.index)} download>
                  <Download className="mr-2 size-4" />
                  Trace ({formatBytes(trace.size)})
                </a>
              </Button>
            )}
            {trace && (
              <span className="text-xs text-muted-foreground">
                Open it at{" "}
                <a className="underline" href="https://trace.playwright.dev" target="_blank" rel="noreferrer">
                  trace.playwright.dev
                </a>{" "}
                to step through every action, network call and DOM snapshot.
              </span>
            )}
          </div>

          {item.log && (
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">Console output</summary>
              <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs">
                {item.log}
              </pre>
            </details>
          )}
          <details open={Boolean(failingLine)}>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Script as it ran
              {failingLine && <span className="text-status-failed"> — failed at line {failingLine}</span>}
            </summary>
            <PickableScript
              pick={refFor({ label: "script", focus: "script" })}
              onAskLines={
                testCase
                  ? (lines) =>
                      askAbout({
                        label: lines.from === lines.to ? `line ${lines.from}` : `lines ${lines.from}–${lines.to}`,
                        focus: "script",
                        lines,
                      })
                  : null
              }
            >
              <CodeView
                className="mt-1"
                code={item.code}
                errorLine={failingLine}
                errorText={failingLine ? errorHeadline(item.error) : undefined}
              />
            </PickableScript>
          </details>
          </div>
        </div>
      )}
    </div>
  );
}

/** The run's sign-off report: summary, each case's result and evidence, and room to sign. */
function SignOffReportButton({ runId }: { runId: string }) {
  const [pending, setPending] = useState(false);

  async function download() {
    setPending(true);
    try {
      await downloadFile(`/api/test-runs/${runId}/report`);
      toast.success("Report downloaded");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Button size="sm" variant="outline" disabled={pending} onClick={() => void download()}>
      {pending ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Download className="mr-2 size-4" />}
      Download report
    </Button>
  );
}

/**
 * The run's environment, opened for editing here: a wrong base URL or
 * variable is often what a failed run shows, and the fix is one form away.
 */
function EditRunEnvironmentButton({ projectId, environmentId }: { projectId: string; environmentId: string }) {
  const [environments, setEnvironments] = useState<RunEnvironmentDto[] | null>(null);
  const [loading, setLoading] = useState(false);
  const editing = environments?.find((env) => env.id === environmentId) ?? null;

  async function open() {
    setLoading(true);
    try {
      const list = await api.get<RunEnvironmentDto[]>(`/api/projects/${projectId}/run-environments`);
      if (!list.some((env) => env.id === environmentId)) {
        toast.error("This run's environment has been deleted.");
        return;
      }
      setEnvironments(list);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={loading} onClick={() => void open()}>
        {loading ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Pencil className="mr-2 size-4" />}
        Edit environment
      </Button>
      <EnvironmentDialog
        projectId={projectId}
        environment={editing}
        onClose={() => setEnvironments(null)}
        otherEnvironments={environments?.filter((env) => env.id !== environmentId)}
      />
    </>
  );
}

/** Every API call the script made, each opening to its request and response. */
function ApiCallsList({ url }: { url: string }) {
  const [calls, setCalls] = useState<ApiCall[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(url)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((data: unknown) => live && setCalls(Array.isArray(data) ? (data as ApiCall[]) : []))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [url]);

  return (
    <div className="rounded-md border">
      <p className="border-b bg-muted/40 px-3 py-1.5 text-xs font-medium">
        API calls{calls ? ` (${calls.length})` : ""}
      </p>
      {failed ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">Could not load the API calls.</p>
      ) : calls === null ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">Loading…</p>
      ) : (
        <ul className="divide-y">
          {calls.map((call, index) => (
            <li key={index}>
              <details open={calls.length === 1}>
                <summary className="flex cursor-pointer items-center gap-3 px-3 py-1.5 font-mono text-xs">
                  <span
                    className={cn(
                      "w-10 shrink-0 font-semibold",
                      call.status === null || call.status >= 500
                        ? "text-status-failed"
                        : call.status >= 400
                          ? "text-status-blocked"
                          : "text-status-passed",
                    )}
                  >
                    {call.status ?? "—"}
                  </span>
                  <span className="w-12 shrink-0 text-muted-foreground">{call.method}</span>
                  <span className="min-w-0 flex-1 truncate" title={call.url}>{call.url}</span>
                  <span className="shrink-0 text-muted-foreground">{formatDuration(call.durationMs)}</span>
                </summary>
                <div className="space-y-2 px-3 pb-3">
                  {call.status === null && call.statusText && (
                    <p className="text-xs text-status-failed">No response: {call.statusText}</p>
                  )}
                  {call.requestBody !== null && (
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">Request body</p>
                      <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 font-mono text-xs">
                        {call.requestBody}
                      </pre>
                    </div>
                  )}
                  {call.status !== null && (
                    <div>
                      <p className="mb-1 text-xs text-muted-foreground">
                        Response {call.status} {call.statusText}
                        {call.responseType ? ` · ${call.responseType}` : ""}
                      </p>
                      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 font-mono text-xs">
                        {call.responseBody ?? "(empty)"}
                      </pre>
                    </div>
                  )}
                  <QrPreviews body={call.responseBody} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What a screenshot shows: the label a script gave it with capture("…") —
 * stored as "01 Customer found.png" — or, for the one Playwright takes, the
 * end of the test.
 */
function screenshotLabel(fileName: string): string {
  const captured = /^\d{2} (.+)\.png$/i.exec(fileName);
  return captured ? captured[1]! : "End of test";
}

/**
 * A run's video, loaded only once someone opens it. A run page has a video
 * for every failure; loading them all up front held the browser's few
 * connections to the app, so the later ones never loaded and sat at 0:00.
 */
function Recording({ url, poster }: { url: string; poster?: string }) {
  const [opened, setOpened] = useState(false);
  return (
    <details onToggle={(event) => setOpened((event.currentTarget as HTMLDetailsElement).open)}>
      <summary className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
        <PlayCircle className="size-3.5" /> Watch the recording
      </summary>
      {opened && (
        <video
          src={url}
          controls
          // Plays as soon as it is opened; a run's video has no sound, and a
          // muted video is never blocked from playing by itself.
          autoPlay
          muted
          playsInline
          // Loaded whole when opened: an older Playwright WebM does not state
          // its length up front, and with only its start the player shows 0:00.
          preload="auto"
          poster={poster}
          className="mt-2 max-h-96 rounded-md border bg-muted"
        />
      )}
    </details>
  );
}

/** The runner's screenshot of a failure with the element marked on it. */
const MARKED_SHOT = "Where it failed";

function Screenshot({
  url,
  label,
  caseLabel,
  className,
  onOpen,
  pick,
}: {
  url: string;
  label: string;
  caseLabel: string;
  className?: string;
  onOpen: () => void;
  /** Pickable for Ask AI while its panel is open. */
  pick?: AssistantRef | null;
}) {
  return (
    <div className={cn("relative", className)} {...pickable(pick)}>
    <button
      type="button"
      onClick={onOpen}
      className="group block space-y-1 text-left"
      title="View larger"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API file, not a static asset */}
      <img
        src={url}
        alt={`${label} — ${caseLabel}`}
        className="h-32 rounded-md border object-cover object-top transition-shadow group-hover:shadow-md"
      />
      <span className="flex max-w-56 items-center gap-1 truncate text-xs text-muted-foreground" title={label}>
        <span className="truncate">{label}</span>
        <Expand className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
      </span>
    </button>
    </div>
  );
}

/** A run's screenshots, large, one at a time: ← and → move between them. */
function ScreenshotViewer({
  shots,
  index,
  caseLabel,
  onIndexChange,
}: {
  shots: { url: string; label: string }[];
  index: number | null;
  caseLabel: string;
  onIndexChange: (index: number | null) => void;
}) {
  const shot = index === null ? null : shots[index];
  const go = (step: number) => index !== null && onIndexChange((index + step + shots.length) % shots.length);
  return (
    <Dialog open={Boolean(shot)} onOpenChange={(open) => !open && onIndexChange(null)}>
      <DialogContent
        className="max-w-[min(96vw,1400px)] gap-3 p-4 sm:max-w-[min(96vw,1400px)]"
        onKeyDown={(event) => {
          if (shots.length < 2) return;
          if (event.key === "ArrowRight") go(1);
          else if (event.key === "ArrowLeft") go(-1);
        }}
      >
        {shot && (
          <>
            <div className="flex items-center gap-3 pr-8">
              <DialogTitle className="min-w-0 flex-1 truncate text-base">
                {shot.label}
                <span className="ml-2 font-normal text-muted-foreground">· {caseLabel}</span>
              </DialogTitle>
              {shots.length > 1 && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {index! + 1} / {shots.length}
                </span>
              )}
              <a
                href={shot.url}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
              >
                Open in new tab
              </a>
            </div>
            <DialogDescription className="sr-only">Screenshot from the run</DialogDescription>
            <div className="relative flex items-center justify-center rounded-md border bg-muted/40">
              {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API file, not a static asset */}
              <img src={shot.url} alt={`${shot.label} — ${caseLabel}`} className="max-h-[78vh] w-auto object-contain" />
              {shots.length > 1 && (
                <>
                  <Button
                    size="icon"
                    variant="secondary"
                    className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full shadow"
                    aria-label="Previous screenshot"
                    onClick={() => go(-1)}
                  >
                    <ChevronLeft className="size-5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="secondary"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full shadow"
                    aria-label="Next screenshot"
                    onClick={() => go(1)}
                  >
                    <ChevronRight className="size-5" />
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * What happened, at the top of a failed item: the failure in plain words,
 * the screen as it failed, and what to do about it — for a draft script, the
 * call only QA can make (the product is wrong, or the script is).
 */
function OutcomeCard({
  failed,
  summary,
  shot,
  caseLabel,
  recorded,
  awaitingDecision,
  canRecord,
  recording,
  onRecord,
  triaging,
  pickResult,
  pickShot,
  onOpenShot,
}: {
  onOpenShot: () => void;
  /** The card and its screenshot, pickable while Ask AI is open. */
  pickResult: AssistantRef | null;
  pickShot: AssistantRef | null;
  failed: boolean;
  summary: string | null;
  shot: { url: string; label: string } | null;
  caseLabel: string;
  recorded: boolean;
  awaitingDecision: boolean;
  canRecord: boolean;
  recording: boolean;
  onRecord: () => void;
  /** "Explain failures with AI" for the whole run is on this one now. */
  triaging: boolean;
}) {
  // Asking AI about it: open Ask AI (the floating robot) and click this card.
  const explainButton = triaging ? (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 className="size-3.5 animate-spin" /> The AI is explaining this failure…
    </span>
  ) : null;
  return (
    <div
      {...pickable(pickResult)}
      className={cn(
        "overflow-hidden rounded-lg border",
        failed ? "border-status-failed/30" : "border-status-blocked/30",
      )}
    >
      <div className={cn("flex flex-col gap-4 p-4 sm:flex-row", failed ? "bg-status-failed/5" : "bg-status-blocked/5")}>
        <div className="min-w-0 flex-1 space-y-1.5">
          <p
            className={cn(
              "flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide",
              failed ? "text-status-failed" : "text-status-blocked",
            )}
          >
            {failed ? <XCircle className="size-4" /> : <AlertTriangle className="size-4" />}
            {failed ? "What went wrong" : "The script could not run"}
          </p>
          {summary && <p className="preserve-lines text-[15px] leading-relaxed">{summary}</p>}
          <p className="text-xs text-muted-foreground">
            {!failed
              ? "Nothing was recorded on the test case. Fix the script and run it again."
              : recorded
                ? "Recorded on the test case as its actual result."
                : awaitingDecision
                  ? "Not recorded yet: this draft script has never passed, so the script itself may be what is wrong."
                  : "Not recorded on the test case."}
          </p>
        </div>
        {shot && (
          <Screenshot
            url={shot.url}
            label={shot.label}
            caseLabel={caseLabel}
            className="shrink-0 self-start"
            onOpen={onOpenShot}
            pick={pickShot}
          />
        )}
      </div>

      {(awaitingDecision && canRecord) || explainButton ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-background px-4 py-3">
          {awaitingDecision && canRecord && (
            <>
              <span className="text-sm font-medium">Is the product wrong, or the script?</span>
              <Button size="sm" variant="destructive" disabled={recording} onClick={onRecord}>
                {recording ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Bug className="mr-2 size-4" />}
                Product is wrong — record as failed
              </Button>
            </>
          )}
          {explainButton}
          {awaitingDecision && canRecord && (
            <span className="text-xs text-muted-foreground">Script is wrong? Fix it and run again.</span>
          )}
        </div>
      ) : null}
    </div>
  );
}

