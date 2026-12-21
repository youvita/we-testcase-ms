"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2, Network } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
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
  CasePlace,
  IaOrganizePlanDto,
  IaOrganizeResult,
} from "@wetestcase/dto";

const placeLabel = (place: CasePlace) =>
  place.subModule ? `${place.module} › ${place.subModule}` : place.module;
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * "Organize by IA": moves every case verifying the IA under its feature's
 * module and sub-feature's sub-module, and groups those modules in their IA
 * module's folder, after showing what would change. Cases keep their TC IDs,
 * results and links; only where they are listed changes.
 */
export function OrganizeByIaDialog({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<IaOrganizePlanDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  async function load() {
    setPlan(null);
    setError(null);
    try {
      setPlan(
        await api.get<IaOrganizePlanDto>(
          `/api/projects/${projectId}/test-cases/organize`,
        ),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function apply() {
    setApplying(true);
    try {
      const result = await api.post<IaOrganizeResult>(
        `/api/projects/${projectId}/test-cases/organize`,
      );
      const parts = [
        result.moved > 0 && plural(result.moved, "test case"),
        result.drafts > 0 && plural(result.drafts, "draft"),
      ].filter(Boolean);
      const done = [
        parts.length > 0 &&
          `Moved ${parts.join(" and ")} into their IA modules`,
        result.regrouped > 0 &&
          `put ${plural(result.regrouped, "module")} in IA folders`,
      ].filter(Boolean);
      toast.success(done.length ? done.join("; ") : "Nothing to move");
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setApplying(false);
    }
  }

  // Grouped by where they go, in list order.
  const groups = new Map<string, NonNullable<typeof plan>["moves"]>();
  for (const move of plan?.moves ?? []) {
    const key = placeLabel(move.to);
    groups.set(key, [...(groups.get(key) ?? []), move]);
  }
  const nothing =
    plan !== null &&
    plan.moves.length === 0 &&
    plan.drafts === 0 &&
    plan.regrouped.length === 0;
  // Modules by the folder they go in.
  const regroup = new Map<string, string[]>();
  for (const { module, folder } of plan?.regrouped ?? []) {
    regroup.set(folder, [...(regroup.get(folder) ?? []), module]);
  }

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
          title="Move cases into folders by IA feature and sub-feature"
        >
          <Network className="h-4 w-4" />
          Organize by IA
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Organize by IA</DialogTitle>
          <DialogDescription>
            Each test case goes in its IA feature&apos;s module (1.1 Common OTP
            rules), in its sub-feature&apos;s sub-module (1.1.2 OTP expiry) or
            in General for the feature itself, and each module in its IA
            module&apos;s folder (Authentication). Folders and modules follow
            the IA&apos;s order. TC IDs, results and requirement links stay as
            they are.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
          {!plan && !error && (
            <p className="flex items-center gap-2 py-6 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Working out what
              would move…
            </p>
          )}
          {error && <p className="text-destructive">{error}</p>}
          {plan && !plan.hasIa && (
            <p className="text-muted-foreground">
              This project has no IA yet. Apply an IA version on Requirements
              first.
            </p>
          )}
          {plan?.hasIa && nothing && (
            <p>
              Every test case and module that follows the IA is already in its
              place.
            </p>
          )}

          {plan?.hasIa && !nothing && (
            <>
              {(plan.moves.length > 0 || plan.drafts > 0) && (
                <p>
                  {plan.moves.length > 0 && (
                    <>
                      <strong>{plural(plan.moves.length, "test case")}</strong>{" "}
                      will move
                    </>
                  )}
                  {plan.moves.length > 0 && plan.drafts > 0 && ", and "}
                  {plan.drafts > 0 && (
                    <>
                      <strong>{plural(plan.drafts, "draft")}</strong> waiting
                      for review
                    </>
                  )}
                  .
                </p>
              )}
              {[...groups.entries()].map(([to, moves]) => (
                <div key={to} className="rounded-md border">
                  <div className="border-b bg-muted/40 px-3 py-1.5 font-medium">
                    {to}{" "}
                    <span className="font-normal text-muted-foreground">
                      · {moves.length}
                    </span>
                  </div>
                  <ul className="divide-y">
                    {moves.map((move) => (
                      <li
                        key={move.testCaseId}
                        className="flex flex-wrap items-baseline gap-x-2 px-3 py-1.5"
                      >
                        <span className="font-mono text-xs">{move.tcId}</span>
                        <span
                          className="min-w-0 flex-1 truncate"
                          title={move.title}
                        >
                          {move.title}
                        </span>
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          from {placeLabel(move.from)}{" "}
                          <ArrowRight className="h-3 w-3" />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}

          {plan?.hasIa && regroup.size > 0 && (
            <div className="rounded-md border">
              <div className="border-b bg-muted/40 px-3 py-1.5 font-medium">
                {plural(plan.regrouped.length, "module")} into folders
              </div>
              <ul className="divide-y">
                {[...regroup.entries()].map(([folder, modules]) => (
                  <li key={folder} className="px-3 py-1.5">
                    <span className="font-medium">{folder}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      ← {modules.join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {plan?.hasIa && plan.unplaced > 0 && (
            <p className="text-muted-foreground">
              {plural(plan.unplaced, "test case")}{" "}
              {plan.unplaced === 1 ? "verifies" : "verify"} no item of the
              current IA and {plan.unplaced === 1 ? "stays" : "stay"} where{" "}
              {plan.unplaced === 1 ? "it is" : "they are"}.
            </p>
          )}
          {plan?.hasIa && !nothing && plan.removedModules.length > 0 && (
            <p className="text-muted-foreground">
              Left empty, and removed: {plan.removedModules.join(", ")}.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {nothing || (plan && !plan.hasIa) ? "Close" : "Cancel"}
          </Button>
          {plan?.hasIa && !nothing && (
            <Button onClick={() => void apply()} disabled={applying}>
              {applying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Organize
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
