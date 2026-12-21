"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";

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
  IaLinkMatchDto,
  IaLinkResult,
  IaLinkStateDto,
} from "@wetestcase/dto";

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * "Link to IA": test cases written before the IA verify their documents'
 * requirements, not the IA's items, so the IA's coverage and Organize by IA
 * leave them out. Claude matches each to the IA item it tests; QA keeps or
 * drops each match, and saving only adds links — the cases' text, TC IDs,
 * modules, results and scripts stay as they are.
 */
export function LinkToIaDialog({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<IaLinkStateDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Matches QA unticked, by test case. */
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  const [job, setJob] = useAiJob(state?.job ?? null, () => void load());

  const base = `/api/projects/${projectId}/test-cases/ia-links`;

  // Each batch done adds matches: show them as they come.
  const progressDone = job?.progressDone ?? 0;
  useEffect(() => {
    if (open && progressDone > 0 && isJobActive(job)) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progressDone]);

  async function load() {
    setError(null);
    try {
      setState(await api.get<IaLinkStateDto>(base));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function find() {
    setStarting(true);
    try {
      setJob(await api.post<AiJobDto>(`${base}/find`, {}));
      setDropped(new Set());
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

  const matches = state?.matches ?? [];
  const kept = matches.filter((match) => !dropped.has(match.testCaseId));

  async function save() {
    setSaving(true);
    try {
      const result = await api.post<IaLinkResult>(base, {
        links: kept.map(({ testCaseId, requirementId }) => ({
          testCaseId,
          requirementId,
        })),
      });
      toast.success(
        `Linked ${plural(result.linked, "test case")} to the IA. Organize by IA can now put them in IA folders.`,
      );
      setDropped(new Set());
      router.refresh();
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const toggle = (ids: string[], keep: boolean) =>
    setDropped((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (keep) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  // Grouped by IA item, in the IA's order (the server sorts them so).
  const groups = new Map<string, IaLinkMatchDto[]>();
  for (const match of matches) {
    groups.set(match.code, [...(groups.get(match.code) ?? []), match]);
  }

  const running = isJobActive(job);
  const failed = job?.status === "FAILED" ? job.error : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setState(null);
          setDropped(new Set());
          void load();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-1.5 text-muted-foreground"
          title="Match test cases made before the IA to the IA items they verify"
        >
          <Link2 className="h-4 w-4" />
          Link to IA
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Link test cases to the IA</DialogTitle>
          <DialogDescription>
            Test cases written before the IA verify the requirements of their
            documents, so the IA&apos;s coverage and Organize by IA leave them
            out. Claude matches each one to the IA item it tests; you keep or
            drop each match. Saving only adds the link: steps, TC IDs,
            modules, results and scripts stay as they are.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
          {!state && !error && (
            <p className="flex items-center gap-2 py-6 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </p>
          )}
          {error && <p className="text-destructive">{error}</p>}
          {state && !state.hasIa && (
            <p className="text-muted-foreground">
              This project has no IA yet. Apply an IA version on Requirements
              first.
            </p>
          )}

          {state?.hasIa && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/30 px-3 py-2">
              <p className="min-w-0 flex-1">
                {state.unlinked === 0 ? (
                  "Every test case verifies an IA item."
                ) : (
                  <>
                    <strong>{plural(state.unlinked, "test case")}</strong>{" "}
                    {state.unlinked === 1 ? "verifies" : "verify"} no IA item
                    yet.
                  </>
                )}
              </p>
              {running ? (
                <>
                  <span className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Matching
                    {job && job.progressTotal > 0
                      ? ` (${job.progressDone} of ${job.progressTotal} batches)`
                      : "…"}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => void cancel()}>
                    Stop
                  </Button>
                </>
              ) : (
                state.unlinked > 0 && (
                  <Button
                    size="sm"
                    variant={matches.length ? "outline" : "default"}
                    onClick={() => void find()}
                    disabled={starting}
                  >
                    {starting ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="mr-1.5 h-4 w-4" />
                    )}
                    {state.job ? "Find matches again" : "Find matches"}
                  </Button>
                )
              )}
            </div>
          )}
          {failed && !running && <p className="text-destructive">{failed}</p>}

          {matches.length > 0 && (
            <>
              <label className="flex items-center gap-2 px-1">
                <Checkbox
                  checked={
                    kept.length === matches.length
                      ? true
                      : kept.length > 0
                        ? "indeterminate"
                        : false
                  }
                  onCheckedChange={(value) =>
                    toggle(
                      matches.map((match) => match.testCaseId),
                      value === true,
                    )
                  }
                />
                <span>
                  {plural(matches.length, "match")} to review
                  {running && " so far"} · {kept.length} kept
                </span>
              </label>
              {[...groups.entries()].map(([code, group]) => {
                const first = group[0]!;
                const keptHere = group.filter(
                  (match) => !dropped.has(match.testCaseId),
                ).length;
                return (
                  <div key={code} className="rounded-md border">
                    <label className="flex items-start gap-2 border-b bg-muted/40 px-3 py-1.5">
                      <Checkbox
                        className="mt-0.5"
                        checked={
                          keptHere === group.length
                            ? true
                            : keptHere > 0
                              ? "indeterminate"
                              : false
                        }
                        onCheckedChange={(value) =>
                          toggle(
                            group.map((match) => match.testCaseId),
                            value === true,
                          )
                        }
                      />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{first.item}</span>
                        {first.path && (
                          <span className="text-muted-foreground">
                            {" "}
                            · {first.path}
                          </span>
                        )}
                        <span className="text-muted-foreground">
                          {" "}
                          · {group.length}
                        </span>
                      </span>
                    </label>
                    <ul className="divide-y">
                      {group.map((match) => (
                        <li key={match.testCaseId}>
                          <label className="flex items-start gap-2 px-3 py-1.5">
                            <Checkbox
                              className="mt-0.5"
                              checked={!dropped.has(match.testCaseId)}
                              onCheckedChange={(value) =>
                                toggle([match.testCaseId], value === true)
                              }
                            />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-baseline gap-2">
                                <span className="shrink-0 font-mono text-xs">
                                  {match.tcId}
                                </span>
                                <span className="truncate" title={match.title}>
                                  {match.title}
                                </span>
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {match.reason && <>{match.reason} · </>}
                                now in {match.place}
                              </span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </>
          )}

          {state && state.unmatched.length > 0 && !running && (
            <details className="rounded-md border px-3 py-1.5">
              <summary className="cursor-pointer text-muted-foreground">
                {plural(state.unmatched.length, "test case")} matched no IA
                item and {state.unmatched.length === 1 ? "stays" : "stay"} as{" "}
                {state.unmatched.length === 1 ? "it is" : "they are"}
              </summary>
              <ul className="mt-1.5 space-y-0.5">
                {state.unmatched.map((testCase) => (
                  <li key={testCase.testCaseId} className="flex gap-2">
                    <span className="shrink-0 font-mono text-xs">
                      {testCase.tcId}
                    </span>
                    <span className="truncate">{testCase.title}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {matches.length ? "Cancel" : "Close"}
          </Button>
          {matches.length > 0 && (
            <Button
              onClick={() => void save()}
              disabled={saving || running || kept.length === 0}
            >
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Link {plural(kept.length, "test case")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
