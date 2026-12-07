"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Loader2,
  MessageCircleQuestion,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  AiJobDto,
  AssistantRef,
  Platform,
  RunEnvironmentDto,
  ScriptWritingResult,
  WebSite,
} from "@wetestcase/dto";
import { AI_MODELS, AI_MODEL_LABELS, type AiModel, type ScenarioDto } from "@wetestcase/dto";
import { ApiError, api, errorMessage } from "@/utils/api-client";

import { LiveView, WatchLiveFields, type LiveChoice } from "./live-view";
import { RunPrompts } from "./run-prompts";
import { RunStatusBadge, formatDuration } from "./run-status-badge";
import { ScriptReferences } from "./script-references";
import { diffLines } from "@/utils/line-diff";
import { CodeView } from "@/components/shared/code-view";
import { errorHeadline, findErrorLine } from "@/utils/error-line";
import { NoEnvironmentHint } from "@/features/environments/components/no-environment-hint";
import { EnvironmentSelect } from "@/features/environments/components/environment-select";
import type { SuggestedVariable } from "@/utils/case-variables";
import { useAssistant } from "@/features/assistant/assistant-provider";
import { pickable } from "@/features/assistant/page-picker";
import { PickableScript } from "@/features/assistant/pickable-script";

/**
 * Ask Claude to write the script. It tries each draft against the chosen
 * environment, so the environment matters as much as the steps.
 */
export function WriteWithClaudeDialog({
  projectId,
  testCaseId,
  platform,
  site = "WEB",
  environments,
  suggestedVariables,
  open,
  onOpenChange,
  onStarted,
  onNeedsSubscription,
}: {
  projectId: string;
  testCaseId: string;
  platform: Platform;
  /** Web cases: the site its pages open on. */
  site?: WebSite;
  environments: RunEnvironmentDto[];
  /** What this case needs from an environment, offered when one is added here. */
  suggestedVariables?: SuggestedVariable[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted: (job: AiJobDto) => void;
  /** Called with a retry when the person has no Claude subscription connected. */
  onNeedsSubscription: (retry: () => void) => void;
}) {
  const [environmentId, setEnvironmentId] = useState(environments[0]?.id ?? "");
  // Blank: the environment's own start page.
  const [startPath, setStartPath] = useState("");
  const [instructions, setInstructions] = useState("");
  const [live, setLive] = useState<LiveChoice>({ liveView: false, speed: "slow" });
  const [model, setModel] = useState<AiModel>("sonnet");
  const [busy, setBusy] = useState(false);
  // Scenarios this case is a later step of: their earlier steps can run first.
  const [scenarios, setScenarios] = useState<{ id: string; name: string; step: number; total: number }[]>([]);
  /** "" tries the case on its own. */
  const [scenarioId, setScenarioId] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    api
      .get<ScenarioDto[]>(`/api/projects/${projectId}/scenarios`)
      .then((list) => {
        if (!live) return;
        const later = list.flatMap((scenario) => {
          const index = scenario.cases.findIndex((c) => c.id === testCaseId);
          return index > 0 ? [{ id: scenario.id, name: scenario.name, step: index + 1, total: scenario.cases.length }] : [];
        });
        setScenarios(later);
        // A later step needs what the steps before it save: on by default.
        setScenarioId((current) => (later.some((s) => s.id === current) ? current : (later[0]?.id ?? "")));
      })
      .catch(() => live && setScenarios([]));
    return () => {
      live = false;
    };
  }, [open, projectId, testCaseId]);
  const selected = environments.some((e) => e.id === environmentId)
    ? environmentId
    : (environments[0]?.id ?? "");
  const selectedEnvironment = environments.find((e) => e.id === selected);
  const envName = selectedEnvironment?.name ?? "the environment";
  // Each site has its own start page.
  const envStart = (site === "ADMIN" ? selectedEnvironment?.adminStartPath : selectedEnvironment?.startPath) ?? "/";

  async function start() {
    setBusy(true);
    try {
      const job = await api.post<AiJobDto>(`/api/test-cases/${testCaseId}/script/write`, {
        environmentId: selected,
        startPath: startPath.trim() || undefined,
        instructions,
        model,
        scenarioId: scenarioId || undefined,
        liveView: live.liveView,
        speed: live.liveView ? live.speed : "normal",
      });
      onOpenChange(false);
      onStarted(job);
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        onOpenChange(false);
        onNeedsSubscription(() => void start());
      } else {
        toast.error(errorMessage(error));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Write the script with AI</DialogTitle>
          <DialogDescription>
            The AI reads this test case, looks at the real{" "}
            {platform === "API" ? "API" : "page"}, writes the script and tries it — up
            to three times — fixing what fails. Tries are script checks: nothing
            is recorded on the case, and nothing is saved until you choose to.
          </DialogDescription>
        </DialogHeader>

        {environments.length === 0 ? (
          <NoEnvironmentHint
            projectId={projectId}
            platforms={[platform]}
            suggestedVariables={suggestedVariables}
            onAdded={(environment) => setEnvironmentId(environment.id)}
          >
            , with the base URL and the test account variables
          </NoEnvironmentHint>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Try it against</Label>
              <EnvironmentSelect
                projectId={projectId}
                environments={environments}
                value={selected}
                onChange={setEnvironmentId}
                suggestedVariables={suggestedVariables}
              />
            </div>
            {platform === "WEB" && (
              <div className="space-y-2">
                <Label htmlFor="start-path">Start page (optional)</Label>
                <Input
                  id="start-path"
                  value={startPath}
                  onChange={(e) => setStartPath(e.target.value)}
                  placeholder={envStart}
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">
                  Leave blank to use {envName}&apos;s start page ({envStart}). Set it only if this
                  case begins somewhere else.
                </p>
              </div>
            )}
            {scenarios.length > 0 && (
              <div className="space-y-2">
                <Label>Run the scenario steps before it</Label>
                <Select value={scenarioId || "none"} onValueChange={(value) => setScenarioId(value === "none" ? "" : value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {scenarios.map((scenario) => (
                      <SelectItem key={scenario.id} value={scenario.id}>
                        {scenario.name} — step {scenario.step} of {scenario.total}
                      </SelectItem>
                    ))}
                    <SelectItem value="none">None — try this case on its own</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {scenarioId
                    ? "Each try runs the steps before this case first, so the values they save (a token, a QR id) are there to read. A step that asks you something waits for your answer here."
                    : "The case runs alone: values earlier steps would save are missing unless the environment has them."}
                </p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="write-instructions">Anything the steps leave out (optional)</Label>
              <Textarea
                id="write-instructions"
                rows={3}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="e.g. Use vars.LOGIN_ID and vars.LOGIN_PASSWORD. After login the home page shows “My Bills”."
              />
            </div>
            <div className="space-y-2">
              <Label>AI model</Label>
              <Select value={model} onValueChange={(value) => setModel(value as AiModel)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AI_MODELS.map((option) => (
                    <SelectItem key={option} value={option}>
                      {AI_MODEL_LABELS[option].label} — {AI_MODEL_LABELS[option].hint}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {platform === "WEB" && <WatchLiveFields value={live} onChange={setLive} />}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy || !selected} onClick={() => void start()}>
            {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
            Start
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const OUTCOMES: Record<
  ScriptWritingResult["outcome"],
  { label: string; icon: typeof CheckCircle2; tone: string }
> = {
  passed: {
    label: "The script passes",
    icon: CheckCircle2,
    tone: "border-status-passed/30 bg-status-passed/10 text-status-passed",
  },
  product_bug: {
    label: "The script works — the product does not meet the expected result",
    icon: XCircle,
    tone: "border-status-failed/30 bg-status-failed/10 text-status-failed",
  },
  needs_info: {
    label: "The AI needs something from you to finish",
    icon: MessageCircleQuestion,
    tone: "border-status-blocked/30 bg-status-blocked/10 text-status-blocked",
  },
  failing: {
    label: "Still failing after three tries",
    icon: CircleAlert,
    tone: "border-status-blocked/30 bg-status-blocked/10 text-status-blocked",
  },
};

/**
 * Where Claude is in writing the script, and what it produced. "Use this
 * script" puts it in the editor; saving stays with QA.
 */
export function ScriptWritingPanel({
  projectId,
  job,
  caseLabel,
  savedCode,
  onUse,
  onSaveAndReport,
  onCancel,
}: {
  projectId: string;
  job: AiJobDto;
  /** The case's TC ID, for what is picked for Ask AI. */
  caseLabel: string;
  /** The script saved on the case, to tell when Claude's is already in use. */
  savedCode: string | null;
  onUse: (code: string) => void;
  /** Save a passing script and report its pass on the case; absent for viewers. */
  onSaveAndReport?: () => Promise<void>;
  /** Stop the job while it is queued or running; absent for viewers. */
  onCancel?: () => Promise<void>;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [reporting, setReporting] = useState(false);
  const { ask } = useAssistant();
  /** The AI's work here, to pick or send to Ask AI. */
  const refFor = (what: string, focus: "result" | "script", lines?: { from: number; to: number }): AssistantRef => ({
    kind: "ai-script",
    jobId: job.id,
    label: `${caseLabel} · ${what}`,
    focus,
    lines,
  });
  async function saveAndReport() {
    if (!onSaveAndReport) return;
    setReporting(true);
    try {
      await onSaveAndReport();
    } finally {
      setReporting(false);
    }
  }
  // The last try's failure, located in the final script — by content, so it
  // still lands right when the final script is that try's.
  const lastFailure = (job.result as ScriptWritingResult | null)?.attempts
    .filter((a) => a.status !== "PASSED")
    .at(-1);
  const lastAttempt = (job.result as ScriptWritingResult | null)?.attempts.at(-1);
  const finalCode = (job.result as ScriptWritingResult | null)?.code ?? "";
  // Mark a line only when it is the line that failed: the final script is
  // the one that ran, or still contains the failing line word for word.
  const failingLine =
    lastFailure && lastAttempt === lastFailure
      ? lastFailure.code === finalCode
        ? findErrorLine(finalCode, lastFailure.error)
        : findErrorLine(finalCode, lastFailure.error, { textOnly: true })
      : null;
  const result = job.result as ScriptWritingResult | null;
  const active = job.status === "QUEUED" || job.status === "RUNNING";
  const outcome = result && !active && job.status === "SUCCEEDED" ? OUTCOMES[result.outcome] : null;

  const passed = outcome !== null && result?.outcome === "passed";
  return (
    <div className="space-y-3 rounded-lg border bg-muted/30 p-3 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <Sparkles className="size-4 text-primary" />
        AI
        {active && (
          <span className="flex items-center gap-1.5 font-normal text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {job.status === "QUEUED"
              ? "waiting for your earlier AI job…"
              : job.progressDone === 0
                ? "opening the page…"
                : `trying draft ${Math.max(1, result?.attempts.length ?? 0)}…`}
          </span>
        )}
        {active && onCancel && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto h-7"
            disabled={cancelling}
            onClick={async () => {
              setCancelling(true);
              try {
                await onCancel();
              } finally {
                setCancelling(false);
              }
            }}
          >
            {cancelling ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <X className="mr-1.5 size-3.5" />}
            Cancel
          </Button>
        )}
      </div>

      {active && job.progressTotal > 0 && (
        <Progress value={(job.progressDone / job.progressTotal) * 100} className="h-1.5" />
      )}

      {active && result?.currentRunId && (
        <>
          {/* The draft may ask for a value, like an SMS code, while it is tried. */}
          <RunPrompts runId={result.currentRunId} canAnswer={Boolean(onCancel)} />
          {result.scenario && result.scenario.before.length > 0 && (
            <p className="text-xs text-muted-foreground">
              <Link
                href={`/projects/${projectId}/automation/runs/${result.currentRunId}`}
                target="_blank"
                className="text-primary hover:underline"
              >
                Open this try
              </Link>{" "}
              to see the earlier steps&apos; responses — a QR to scan, say.
            </p>
          )}
        </>
      )}

      {/*
        Mounted for the whole job, not per try: the last frame stays up while
        the page is still and while the AI writes the next version.
      */}
      {active && <LiveView runId={result?.currentRunId ?? null} quietWhenEmpty sticky />}

      {result?.scenario && result.scenario.before.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Step {result.scenario.step} of {result.scenario.total} in {result.scenario.name}: each try runs{" "}
          {result.scenario.before.map((step, index) => (
            <span key={step.testCaseId}>
              {index > 0 && ", "}
              <Link
                href={`/projects/${projectId}/test-cases/${step.testCaseId}`}
                title={step.title}
                className={cn("hover:underline", step.hasScript ? "text-primary" : "text-muted-foreground line-through")}
              >
                {step.tcId}
              </Link>
            </span>
          ))}{" "}
          first.
          {result.scenario.before.some((step) => !step.hasScript) &&
            " Crossed-out steps have no script yet, so they are skipped."}
        </p>
      )}

      <ScriptReferences projectId={projectId} references={result?.references} />

      {result && result.attempts.length > 0 && (
        <AttemptList
          projectId={projectId}
          attempts={result.attempts}
          // Once it passes, the road there matters less: fold it away.
          folded={!active && job.status === "SUCCEEDED" && result.outcome === "passed"}
        />
      )}

      {job.status === "FAILED" && (
        // Cancelling is a choice, not a failure: say it plainly.
        <p
          className={job.error?.startsWith("Cancelled") ? "text-muted-foreground" : "text-status-failed"}
          {...pickable(refFor("AI's result", "result"))}
        >
          {job.error}
        </p>
      )}

      {outcome && result && (
        <>
          <p
            className={cn("flex items-start gap-2 rounded-md border px-3 py-2", outcome.tone)}
            {...pickable(refFor("AI's result", "result"))}
          >
            <outcome.icon className="mt-0.5 size-4 shrink-0" />
            <span>
              <span className="font-medium">{outcome.label}</span>
              {result.notes && <span className="block text-foreground/80">{result.notes}</span>}
            </span>
          </p>
          <details>
            <summary className="cursor-pointer text-xs text-muted-foreground">
              Show the script the AI wrote
              {lastFailure && failingLine && (
                <span className="text-status-failed"> — failed at line {failingLine}</span>
              )}
            </summary>
            <PickableScript
              pick={refFor("AI's script", "script")}
              onAskLines={(lines) =>
                ask(
                  refFor(
                    `AI's script, line${lines.from === lines.to ? ` ${lines.from}` : `s ${lines.from}–${lines.to}`}`,
                    "script",
                    lines,
                  ),
                )
              }
            >
              <CodeView
                className="mt-1"
                code={result.code}
                errorLine={failingLine}
                errorText={lastFailure ? errorHeadline(lastFailure.error) : undefined}
              />
            </PickableScript>
          </details>
          {result.recordedExecutionId ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CheckCircle2 className="size-3.5 text-status-passed" />
              {savedCode?.trim() === result.code.trim() ? "This is the saved script, and its" : "Its"} pass is
              reported on the case.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {passed && onSaveAndReport && (
                <Button size="sm" disabled={reporting} onClick={() => void saveAndReport()}>
                  {reporting && <Loader2 className="mr-2 size-4 animate-spin" />}
                  {savedCode?.trim() === result.code.trim() ? "Report result" : "Save script & report result"}
                </Button>
              )}
              {savedCode?.trim() === result.code.trim() ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CheckCircle2 className="size-3.5 text-status-passed" />
                  This is the saved script.
                </p>
              ) : (
                <Button
                  size="sm"
                  variant={passed && onSaveAndReport ? "outline" : "default"}
                  onClick={() => onUse(result.code)}
                >
                  Use this script
                </Button>
              )}
            </div>
          )}
          {passed && onSaveAndReport && !result.recordedExecutionId && (
            <p className="text-xs text-muted-foreground">
              Reporting records this passing check as the case&apos;s result, with its screenshots — no
              need to run it again.
            </p>
          )}
        </>
      )}
    </div>
  );
}

type Attempt = ScriptWritingResult["attempts"][number];

/**
 * Claude's tries, one per row: how each run went, where it failed, and what
 * Claude changed to get there. After a pass, folded to one line.
 */
function AttemptList({
  projectId,
  attempts,
  folded,
}: {
  projectId: string;
  attempts: Attempt[];
  folded: boolean;
}) {
  const [open, setOpen] = useState(!folded);
  const own = attempts.filter((a) => !a.earlier);
  const failedBefore = own.length - 1;

  if (folded && !open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className="size-3.5" />
        <span className="font-medium text-status-passed">
          Passed on try {own.length}
        </span>
        {failedBefore > 0 && `after ${failedBefore} failed ${failedBefore === 1 ? "try" : "tries"}`}
        <span className="underline">show the tries</span>
      </button>
    );
  }

  return (
    <div className="space-y-1">
      {folded && (
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className="size-3.5" />
          Hide the tries
        </button>
      )}
      <ol className="space-y-2">
        {attempts.map((attempt, index) => {
          const label = attempt.earlier
            ? "Starting script"
            : `Try ${attempts.slice(0, index + 1).filter((a) => !a.earlier).length}`;
          const before = index > 0 ? attempts[index - 1] : undefined;
          const changes = before && !attempt.earlier ? diffLines(before.code, attempt.code) : [];
          const changed = Math.max(
            changes.filter((line) => line.kind === "added").length,
            changes.filter((line) => line.kind === "removed").length,
          );
          const line = attempt.error ? findErrorLine(attempt.code, attempt.error) : null;
          const timedOut = attempt.error?.startsWith("Timed out");
          return (
            <li key={attempt.runId} className="text-xs">
              {/* One line whatever the error's length: it truncates, and
                  the full text is on hover and in the run. */}
              <div className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
                <RunStatusBadge status={attempt.status} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={attempt.error ?? undefined}>
                  {attempt.status === "PASSED" ? (
                    // Older tries have no duration recorded.
                    attempt.durationMs != null ? `in ${formatDuration(attempt.durationMs)}` : ""
                  ) : (
                    <>
                      {line && <span className="font-medium text-status-failed">line {line}: </span>}
                      {timedOut
                        ? `timed out after ${formatDuration(attempt.durationMs ?? 60_000)}`
                        : errorHeadline(attempt.error)}
                    </>
                  )}
                </span>
                <Link
                  href={`/projects/${projectId}/automation/runs/${attempt.runId}`}
                  className="shrink-0 text-primary hover:underline"
                >
                  Open run ›
                </Link>
              </div>
              {(attempt.change || changed > 0) && (
                <p className="mt-0.5 pl-[6.5rem] text-muted-foreground">
                  {attempt.change}
                  {attempt.change && changed > 0 && " · "}
                  {changed > 0 && `${changed} line${changed === 1 ? "" : "s"} changed`}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
