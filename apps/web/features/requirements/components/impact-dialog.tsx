"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, ChevronRight, CircleHelp, Loader2, Pencil, Sparkles, X } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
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
import { Textarea } from "@/components/ui/textarea";
import { isJobActive, useAiJob } from "@/features/ai/use-ai-job";
import { cn } from "@/lib/utils";
import type {
  AiJobDto,
  DocImpactDto,
  ImpactDecisionInput,
  ImpactDecisionResult,
  ImpactItemDto,
  ImpactText,
} from "@wetestcase/dto";
import { api, errorMessage } from "@/utils/api-client";
import { formatRelative } from "@/utils/format";
import { diffLines } from "@/utils/line-diff";

import type { StartAi } from "./requirements-workspace";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const FIELDS: { key: keyof ImpactText; label: string; rows: number }[] = [
  { key: "title", label: "Title", rows: 1 },
  { key: "preconditions", label: "Preconditions", rows: 3 },
  { key: "steps", label: "Steps", rows: 6 },
  { key: "expectedResult", label: "Expected result", rows: 5 },
];

const GROUPS = [
  {
    action: "UPDATE",
    title: "Update",
    hint: "The document makes part of the text wrong. Accepting saves the new text on the test case.",
    accept: "Accept",
    done: "Updated",
    all: "Accept all",
  },
  {
    action: "REMOVE",
    title: "No longer needed",
    hint: "The document takes away what these test. Accepting moves the test case to the Trash, where it can be restored.",
    accept: "Move to Trash",
    done: "Moved to Trash",
    all: null,
  },
  {
    action: "ADD",
    title: "New test cases",
    hint: "Nothing tests these yet. Accepting adds the test case. It waits in Test case drafts when a PO has to verify its requirement or accept it first.",
    accept: "Accept",
    done: "Accepted",
    all: "Accept all",
  },
] as const;

type Group = (typeof GROUPS)[number];

/**
 * "Check impact": what a document — a development request, usually — changes
 * about the project's test cases. The AI reads it against every case and
 * suggests; QA accepts, edits or skips each suggestion here, and only that
 * changes anything (services/ai-impact.service.ts).
 */
export function ImpactDialog({
  projectId,
  docId,
  onClose,
  startAi,
}: {
  projectId: string;
  docId: string | null;
  onClose: () => void;
  startAi: StartAi;
}) {
  return (
    <Dialog open={docId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-4xl">
        {docId && <ImpactReview key={docId} projectId={projectId} docId={docId} onClose={onClose} startAi={startAi} />}
      </DialogContent>
    </Dialog>
  );
}

function ImpactReview({
  projectId,
  docId,
  onClose,
  startAi,
}: {
  projectId: string;
  docId: string;
  onClose: () => void;
  startAi: StartAi;
}) {
  const router = useRouter();
  const [state, setState] = useState<DocImpactDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  /** The suggestions being saved. */
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<{ group: Group; ids: string[] } | null>(null);
  const url = `/api/requirement-docs/${docId}/impact`;

  const load = useCallback(async () => {
    setError(null);
    try {
      setState(await api.get<DocImpactDto>(url));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [url]);
  useEffect(() => void load(), [load]);

  const [job, setJob] = useAiJob(state?.job ?? null, () => void load());
  const running = isJobActive(job);
  const review = state?.review ?? null;
  const outdated = review !== null && state !== null && review.docVersion !== state.docVersion;
  const open = review?.items.filter((item) => !item.decision) ?? [];

  async function check() {
    setStarting(true);
    await startAi(async () => {
      const started = await api.post<AiJobDto>(url, {});
      setJob(started);
      return started;
    });
    setStarting(false);
  }

  async function decide(ids: string[], action: ImpactDecisionInput["action"], text?: ImpactText): Promise<boolean> {
    if (!review) return false;
    setBusy(new Set(ids));
    try {
      const result = await api.post<ImpactDecisionResult>(`${url}/decide`, {
        jobId: review.jobId,
        itemIds: ids,
        action,
        ...(text ? { text } : {}),
      } satisfies ImpactDecisionInput);
      const saved = result.accepted + result.skipped;
      const added = review.items.filter((item) => ids.includes(item.id) && item.action === "ADD").length;
      const waiting = action === "accept" && added > 0 ? result.accepted - result.created : 0;
      if (saved > 0) {
        toast.success(`${action === "accept" ? "Accepted" : "Skipped"} ${plural(saved, "suggestion")}`, {
          description: waiting > 0 ? `${plural(waiting, "new test case")} ${waiting === 1 ? "waits" : "wait"} for the PO in Test case drafts.` : undefined,
        });
      }
      if (result.left > 0) {
        toast.message(`${plural(result.left, "suggestion")} left alone`, {
          description: "Decided already, or the test case was edited since the check.",
        });
      }
      router.refresh();
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      // Also after a refusal: it usually means the list has moved on.
      await load();
      setBusy(new Set());
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Impact on test cases</DialogTitle>
        <DialogDescription>
          {state ? `What "${state.docTitle}" changes about this project's test cases, and new ones for what they do not cover. ` : ""}
          The AI suggests; nothing changes until you accept it.
        </DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1 text-sm">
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
                    : `Checking ${plural(state.caseCount, "test case")}${job && job.progressTotal > 0 ? ` (step ${job.progressDone + 1} of ${job.progressTotal})` : "…"}`}
                </span>
              ) : review ? (
                <>
                  Checked {plural(review.checked.length, "test case")} {formatRelative(review.finishedAt)} ·{" "}
                  <strong>{open.length}</strong> to review
                </>
              ) : (
                <>
                  Not checked yet. The AI reads the document against {plural(state.caseCount, "test case")}.
                </>
              )}
            </p>
            {!running && (
              <Button size="sm" variant={review && !outdated ? "outline" : "default"} disabled={starting} onClick={() => void check()}>
                {starting ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
                {review ? "Check again" : "Check impact"}
              </Button>
            )}
          </div>
        )}

        {!running && job?.status === "FAILED" && job.error && (
          <p className="text-destructive">The latest check did not finish: {job.error}</p>
        )}
        {outdated && !running && (
          <p className="rounded-md border border-status-blocked/30 bg-status-blocked/5 px-3 py-2">
            These suggestions are from version {review.docVersion}; the document is now version {state.docVersion}. Check
            it again before accepting any.
          </p>
        )}

        {review && review.items.length === 0 && (
          <p className="py-6 text-center text-muted-foreground">
            The AI found no test case this document changes, and no scenario missing.
          </p>
        )}

        {review &&
          GROUPS.map((group) => {
            const items = review.items.filter((item) => item.action === group.action);
            if (items.length === 0) return null;
            const ready = items.filter((item) => !item.decision && !item.stale);
            return (
              <section key={group.action} className="space-y-2">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h3 className="font-medium">
                      {group.title} ({items.length})
                    </h3>
                    <p className="text-xs text-muted-foreground">{group.hint}</p>
                  </div>
                  {group.all && ready.length > 1 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy.size > 0 || running || outdated}
                      onClick={() => setConfirming({ group, ids: ready.map((item) => item.id) })}
                    >
                      {group.all} ({ready.length})
                    </Button>
                  )}
                </div>
                <div className="divide-y rounded-md border">
                  {items.map((item) => (
                    <ImpactRow
                      key={`${review.jobId}:${item.id}`}
                      projectId={projectId}
                      group={group}
                      item={item}
                      saving={busy.has(item.id)}
                      disabled={busy.size > 0 || running}
                      canAccept={!outdated && !item.stale}
                      onDecide={(action, text) => decide([item.id], action, text)}
                    />
                  ))}
                </div>
              </section>
            );
          })}

        {review && review.checked.length > 0 && (
          <details className="rounded-md border px-3 py-1.5">
            <summary className="cursor-pointer text-muted-foreground">
              What was checked: {plural(review.checked.length, "test case")}. The AI can miss one, so look through the
              titles if something seems absent.
            </summary>
            <ul className="mt-1.5 max-h-60 space-y-0.5 overflow-y-auto">
              {review.checked.map((row) => (
                <li key={row.tcId} className="flex gap-2">
                  <span className="shrink-0 font-mono text-xs leading-5">{row.tcId}</span>
                  <span className="truncate">{row.title}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      </DialogFooter>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(next) => !next && setConfirming(null)}
        title={
          confirming?.group.action === "UPDATE"
            ? `Update ${plural(confirming.ids.length, "test case")}?`
            : `Add ${plural(confirming?.ids.length ?? 0, "test case")}?`
        }
        description={
          confirming?.group.action === "UPDATE"
            ? "Their text is replaced with the suggested text, including any you have not opened here."
            : "Including any you have not opened here. One that needs the PO first waits in Test case drafts."
        }
        confirmLabel={confirming?.group.action === "UPDATE" ? "Update all" : "Add all"}
        destructive={false}
        onConfirm={async () => {
          if (confirming && !(await decide(confirming.ids, "accept"))) throw new Error("not saved");
        }}
      />
    </>
  );
}

function ImpactRow({
  projectId,
  group,
  item,
  saving,
  disabled,
  canAccept,
  onDecide,
}: {
  projectId: string;
  group: Group;
  item: ImpactItemDto;
  saving: boolean;
  disabled: boolean;
  canAccept: boolean;
  onDecide: (action: ImpactDecisionInput["action"], text?: ImpactText) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ImpactText | null>(null);
  const title = item.before?.title ?? item.after?.title ?? "";
  const { decision } = item;

  return (
    <div className={cn("px-3 py-2", decision && "bg-muted/30")}>
      <div className="flex items-start gap-2">
        <button
          type="button"
          className="mt-0.5 rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
          aria-label={open ? `Hide the text of ${title}` : `Show the text of ${title}`}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className={cn("flex flex-wrap items-baseline gap-x-2", decision && "text-muted-foreground")}>
            {item.tcId &&
              (item.testCaseId && item.stale !== "GONE" && !(decision?.action === "ACCEPTED" && item.action === "REMOVE") ? (
                <Link
                  href={`/projects/${projectId}/test-cases/${item.testCaseId}`}
                  target="_blank"
                  className="font-mono text-xs underline-offset-2 hover:underline"
                >
                  {item.tcId}
                </Link>
              ) : (
                <span className="font-mono text-xs">{item.tcId}</span>
              ))}
            <span className="font-medium">{title}</span>
          </p>
          <p className="text-muted-foreground">{item.reason}</p>
          <p className="text-xs text-muted-foreground">
            {item.tcIdStart && !decision && <span className="font-mono">{item.tcIdStart}##</span>}
            {item.tcIdStart && !decision && " · "}
            {item.place}
            {item.requirementCodes.length > 0 && ` · verifies ${item.requirementCodes.join(", ")}`}
          </p>
          {item.questions.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs">
              {item.questions.map((question) => (
                <li key={question} className="flex items-start gap-1.5">
                  <CircleHelp className="mt-0.5 size-3.5 shrink-0 text-status-blocked" aria-hidden />
                  <span>
                    <span className="font-medium">For the PO: </span>
                    {question}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {item.stale && (
            <p className="mt-1 text-xs text-status-blocked">
              {item.stale === "GONE"
                ? "This test case is no longer in the project."
                : "This test case was edited since the check. Check again for a suggestion that fits it, or skip this one."}
            </p>
          )}
        </div>

        {decision ? (
          <span className="shrink-0 text-xs text-muted-foreground" title={formatRelative(decision.at)}>
            {decision.action === "ACCEPTED" ? group.done : "Skipped"} by {decision.byName}
          </span>
        ) : (
          !draft && (
            <div className="flex shrink-0 gap-1">
              <Button size="sm" className="h-7" disabled={disabled || !canAccept} onClick={() => void onDecide("accept")}>
                {saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Check className="mr-1.5 size-3.5" />}
                {group.accept}
              </Button>
              {item.action === "UPDATE" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7"
                  disabled={disabled || !canAccept}
                  onClick={() => {
                    setDraft(item.after);
                    setOpen(true);
                  }}
                >
                  <Pencil className="mr-1.5 size-3.5" />
                  Edit
                </Button>
              )}
              <Button size="sm" variant="ghost" className="h-7" disabled={disabled} onClick={() => void onDecide("skip")}>
                <X className="mr-1.5 size-3.5" />
                Skip
              </Button>
            </div>
          )
        )}
      </div>

      {open &&
        (draft ? (
          <div className="ml-6 mt-3 space-y-3">
            {FIELDS.map(({ key, label, rows }) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={`impact-${item.id}-${key}`}>{label}</Label>
                {rows === 1 ? (
                  <Input
                    id={`impact-${item.id}-${key}`}
                    value={draft[key]}
                    onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  />
                ) : (
                  <Textarea
                    id={`impact-${item.id}-${key}`}
                    rows={rows}
                    value={draft[key]}
                    onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  />
                )}
              </div>
            ))}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={saving} onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={disabled || draft.title.trim().length < 3}
                onClick={() => void onDecide("accept", draft).then((saved) => saved && setDraft(null))}
              >
                {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
                Save on the test case
              </Button>
            </div>
          </div>
        ) : (
          <div className="ml-6 mt-3 space-y-3">
            {FIELDS.map(({ key, label }) => (
              <FieldText key={key} label={label} before={item.before?.[key] ?? null} after={item.after?.[key] ?? null} />
            ))}
          </div>
        ))}
    </div>
  );
}

/** One field: a line diff when it changes, else its text. */
function FieldText({ label, before, after }: { label: string; before: string | null; after: string | null }) {
  const changed = before !== null && after !== null && before !== after;
  const text = after ?? before ?? "";
  if (!changed && !text) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">
        {label}
        {changed && <span className="ml-2 text-primary">Changed</span>}
      </p>
      {changed ? (
        <div className="mt-0.5 overflow-hidden rounded border text-sm">
          {diffLines(before, after)
            // An empty field is one blank line to the diff: nothing to show.
            .filter((line) => line.text !== "" || line.kind === "same")
            .map((line, index) => (
              <p
                key={index}
                className={cn(
                  "whitespace-pre-wrap break-words px-2 py-0.5",
                  line.kind === "removed" && "bg-status-failed/10 line-through decoration-status-failed/50",
                  line.kind === "added" && "bg-status-passed/10",
                )}
              >
                <span className="sr-only">{line.kind === "removed" ? "Before: " : line.kind === "added" ? "After: " : ""}</span>
                {line.text || " "}
              </p>
            ))}
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words">{text}</p>
      )}
    </div>
  );
}
