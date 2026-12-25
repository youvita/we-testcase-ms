"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles, Star } from "lucide-react";
import { toast } from "sonner";

import { PolarityBadge } from "@/components/shared/priority-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { isJobActive, useAiJob } from "@/features/ai/use-ai-job";
import { api, errorMessage } from "@/utils/api-client";
import type {
  AiJobDto,
  CasePolarity,
  KeyCaseSaveInput,
  KeyCaseSaveResult,
  KeyCaseStateDto,
  KeyCaseSuggestionDto,
} from "@wetestcase/dto";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * "Suggest key cases": the AI labels every case positive or negative and
 * suggests the few that matter most in each area. QA keeps or drops each key
 * case and can flip a label; only what they keep is saved, and a label or
 * star given by hand is never changed (services/ai-key-cases.service.ts).
 */
export function KeyCasesDialog({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<KeyCaseStateDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Key cases QA unticked, and labels they flipped, by test case. */
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [job, setJob] = useAiJob(state?.job ?? null, () => void load());
  const running = isJobActive(job);

  const base = `/api/projects/${projectId}/test-cases/key-cases`;

  // Each batch done adds suggestions: show them as they come.
  const progressDone = job?.progressDone ?? 0;
  useEffect(() => {
    if (open && progressDone > 0 && running) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressDone]);

  async function load() {
    setError(null);
    try {
      setState(await api.get<KeyCaseStateDto>(base));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function forget() {
    setDropped(new Set());
    setFlipped(new Set());
  }

  async function suggest() {
    setStarting(true);
    try {
      await api.post<AiJobDto>(`${base}/suggest`, {});
      forget();
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    if (!job) return;
    try {
      setJob(await api.post<AiJobDto>(`/api/ai-jobs/${job.id}/cancel`));
      void load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const suggestions = state?.suggestions ?? [];
  const keys = suggestions.filter((item) => item.key);
  const kept = keys.filter((item) => !dropped.has(item.testCaseId));
  const labels = suggestions.filter((item) => item.polarity);
  const polarityOf = (item: KeyCaseSuggestionDto): CasePolarity | null =>
    item.polarity && flipped.has(item.testCaseId)
      ? item.polarity === "POSITIVE"
        ? "NEGATIVE"
        : "POSITIVE"
      : item.shownPolarity;

  async function save() {
    if (!job) return;
    setSaving(true);
    try {
      const idsOf = (polarity: CasePolarity) =>
        labels.filter((item) => polarityOf(item) === polarity).map((item) => item.testCaseId);
      const result = await api.post<KeyCaseSaveResult>(base, {
        jobId: job.id,
        keyIds: kept.map((item) => item.testCaseId),
        positiveIds: idsOf("POSITIVE"),
        negativeIds: idsOf("NEGATIVE"),
      } satisfies KeyCaseSaveInput);
      toast.success(`Saved ${plural(result.key, "key case")} and ${plural(result.labelled, "label")}`, {
        description: "Turn on Key cases above the list to see only the key ones.",
      });
      forget();
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(errorMessage(err));
      await load();
    } finally {
      setSaving(false);
    }
  }

  const flip = (id: string, set: Set<string>) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };

  /** The label, which a click flips when the AI suggested it. */
  function label(item: KeyCaseSuggestionDto) {
    const polarity = polarityOf(item);
    if (!polarity) return null;
    if (!item.polarity) return <PolarityBadge polarity={polarity} />;
    return (
      <button
        type="button"
        className="rounded-full hover:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title="Click to switch between positive and negative"
        aria-label={`${item.tcId} is ${polarity.toLowerCase()}. Switch it`}
        onClick={() => setFlipped((current) => flip(item.testCaseId, current))}
      >
        <PolarityBadge polarity={polarity} />
      </button>
    );
  }

  const groups = new Map<string, KeyCaseSuggestionDto[]>();
  for (const item of keys) groups.set(item.place, [...(groups.get(item.place) ?? []), item]);
  const count = (polarity: CasePolarity) => kept.filter((item) => polarityOf(item) === polarity).length;
  const failed = job?.status === "FAILED" ? job.error : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setState(null);
          forget();
          void load();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" title="The AI suggests the most important positive and negative cases, for you to review">
          <Star className="mr-2 size-4" />
          Suggest key cases
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Suggest key cases</DialogTitle>
          <DialogDescription>
            The AI labels each test case positive (it works) or negative (it is refused), and picks the few that matter
            most in each area. Nothing is saved until you review it, and what you starred or labelled yourself stays.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
          {!state && !error && (
            <p className="flex items-center gap-2 py-6 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading…
            </p>
          )}
          {error && <p className="text-destructive">{error}</p>}

          {state && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/30 px-3 py-2">
              <p className="min-w-0 flex-1">
                <strong>{plural(state.keyCount, "key case")}</strong> of {state.total} · {state.unlabelled} not labelled
              </p>
              {running ? (
                <>
                  <span className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" />
                    {job?.status === "QUEUED"
                      ? "Waiting for your earlier AI job to finish…"
                      : `Reading the test cases${job && job.progressTotal > 0 ? ` (${job.progressDone} of ${job.progressTotal} parts)` : "…"}`}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => void cancel()}>
                    Stop
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant={suggestions.length ? "outline" : "default"}
                  disabled={starting || state.total === 0}
                  onClick={() => void suggest()}
                >
                  {starting ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <Sparkles className="mr-1.5 size-4" />}
                  {suggestions.length ? "Suggest again" : "Suggest"}
                </Button>
              )}
            </div>
          )}
          {failed && !running && <p className="text-destructive">{failed}</p>}
          {state && !running && !failed && state.job && suggestions.length === 0 && (
            <p className="py-4 text-center text-muted-foreground">Nothing to review.</p>
          )}

          {keys.length > 0 && (
            <>
              <p className="px-1">
                <strong>{kept.length}</strong> of {plural(keys.length, "suggested key case")} kept{running && " so far"} ·{" "}
                {count("POSITIVE")} positive, {count("NEGATIVE")} negative
              </p>
              {[...groups.entries()].map(([place, items]) => (
                <div key={place} className="rounded-md border">
                  <p className="border-b bg-muted/40 px-3 py-1.5 font-medium">{place}</p>
                  <ul className="divide-y">
                    {items.map((item) => (
                      <li key={item.testCaseId} className="flex items-start gap-2 px-3 py-1.5">
                        <label className="flex min-w-0 flex-1 items-start gap-2">
                          <Checkbox
                            className="mt-0.5"
                            checked={!dropped.has(item.testCaseId)}
                            onCheckedChange={() => setDropped((current) => flip(item.testCaseId, current))}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-2">
                              <span className="shrink-0 font-mono text-xs">{item.tcId}</span>
                              <span>{item.title}</span>
                            </span>
                            {item.reason && <span className="block text-xs text-muted-foreground">{item.reason}</span>}
                          </span>
                        </label>
                        {label(item)}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}

          {labels.length > 0 && (
            <details className="rounded-md border px-3 py-1.5">
              <summary className="cursor-pointer text-muted-foreground">
                {plural(labels.length, "suggested label")}: click one to switch it
              </summary>
              <ul className="mt-1.5 max-h-80 space-y-1 overflow-y-auto">
                {labels.map((item) => (
                  <li key={item.testCaseId} className="flex items-center gap-2">
                    <span className="shrink-0 font-mono text-xs">{item.tcId}</span>
                    <span className="min-w-0 flex-1 truncate" title={item.title}>
                      {item.title}
                    </span>
                    {label(item)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
          {suggestions.length > 0 && (
            <Button disabled={saving || running} onClick={() => void save()}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
              Save {plural(kept.length, "key case")} and {plural(labels.length, "label")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
