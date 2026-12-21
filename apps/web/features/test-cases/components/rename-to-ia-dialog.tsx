"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Hash, Loader2 } from "lucide-react";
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
import { api, errorMessage } from "@/utils/api-client";
import type {
  IaRenameDto,
  IaRenamePlanDto,
  IaRenameResult,
} from "@wetestcase/dto";

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * "Rename to IA codes": cases linked to the IA after they were written keep
 * their old TC IDs. This shows the IA-style ID each would get (TC-1.1.1-01),
 * then renames the ones QA keeps. The old ID is remembered: client result
 * sheets, Excel re-imports and search still find the case by it.
 */
export function RenameToIaDialog({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<IaRenamePlanDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Renames QA unticked, by test case. */
  const [dropped, setDropped] = useState<Set<string>>(new Set());

  const base = `/api/projects/${projectId}/test-cases/ia-rename`;

  async function load() {
    setPlan(null);
    setError(null);
    setDropped(new Set());
    try {
      setPlan(await api.get<IaRenamePlanDto>(base));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const renames = plan?.renames ?? [];
  const kept = renames.filter((rename) => !dropped.has(rename.testCaseId));

  async function save() {
    setSaving(true);
    try {
      const result = await api.post<IaRenameResult>(base, {
        testCaseIds: kept.map((rename) => rename.testCaseId),
      });
      toast.success(
        `Renamed ${plural(result.renamed, "test case")} to IA codes. Their old IDs still find them.`,
      );
      setOpen(false);
      router.refresh();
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
  const groups = new Map<string, IaRenameDto[]>();
  for (const rename of renames) {
    groups.set(rename.code, [...(groups.get(rename.code) ?? []), rename]);
  }
  const tick = (count: number, of: number) =>
    count === of ? true : count > 0 ? "indeterminate" : false;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-1.5 text-muted-foreground"
          title="Give linked test cases TC IDs made from their IA code"
        >
          <Hash className="h-4 w-4" />
          Rename to IA codes
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Rename test cases to IA codes</DialogTitle>
          <DialogDescription>
            Each test case linked to an IA item gets the TC ID a case drafted
            from that item would get, e.g. TC-1.1.1-01. Only the ID changes:
            results, history, scripts and links stay. The old ID is kept, so
            client result sheets, Excel re-imports and search still find the
            case by it.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
          {!plan && !error && (
            <p className="flex items-center gap-2 py-6 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Working out the new
              IDs…
            </p>
          )}
          {error && <p className="text-destructive">{error}</p>}
          {plan && !plan.hasIa && (
            <p className="text-muted-foreground">
              This project has no IA yet. Apply an IA version on Requirements
              first.
            </p>
          )}
          {plan?.hasIa && renames.length === 0 && (
            <p>
              Every test case linked to the IA already has an IA-style TC ID.
              Link more with <strong>Link to IA</strong> first.
            </p>
          )}

          {renames.length > 0 && (
            <>
              <label className="flex items-center gap-2 px-1">
                <Checkbox
                  checked={tick(kept.length, renames.length)}
                  onCheckedChange={(value) =>
                    toggle(
                      renames.map((rename) => rename.testCaseId),
                      value === true,
                    )
                  }
                />
                <span>
                  {plural(renames.length, "test case")} to rename ·{" "}
                  {kept.length} kept
                </span>
              </label>
              {[...groups.entries()].map(([code, group]) => {
                const keptHere = group.filter(
                  (rename) => !dropped.has(rename.testCaseId),
                ).length;
                return (
                  <div key={code} className="rounded-md border">
                    <label className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5">
                      <Checkbox
                        checked={tick(keptHere, group.length)}
                        onCheckedChange={(value) =>
                          toggle(
                            group.map((rename) => rename.testCaseId),
                            value === true,
                          )
                        }
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {group[0]!.item}
                      </span>
                      <span className="text-muted-foreground">
                        {group.length}
                      </span>
                    </label>
                    <ul className="divide-y">
                      {group.map((rename) => (
                        <li key={rename.testCaseId}>
                          <label className="flex items-center gap-2 px-3 py-1.5 font-mono text-xs">
                            <Checkbox
                              checked={!dropped.has(rename.testCaseId)}
                              onCheckedChange={(value) =>
                                toggle([rename.testCaseId], value === true)
                              }
                            />
                            <span className="min-w-0 truncate text-muted-foreground">
                              {rename.from}
                            </span>
                            <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span className="shrink-0">{rename.to}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {renames.length ? "Cancel" : "Close"}
          </Button>
          {renames.length > 0 && (
            <Button
              onClick={() => void save()}
              disabled={saving || kept.length === 0}
            >
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Rename {plural(kept.length, "test case")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
