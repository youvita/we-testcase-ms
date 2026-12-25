"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ChevronLeft, ChevronRight, CircleHelp, ExternalLink, Loader2, Pencil, Trash2, TriangleAlert, Star } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { PlatformBadge, PolarityBadge, PriorityBadge, TestTypeBadge } from "@/components/shared/priority-badge";
import { StatusBadge } from "@/components/shared/status-badge";
import type { ExecutionStatus, TestCaseListItem } from "@/types";
import { api, errorMessage } from "@/utils/api-client";
import { formatDateTime } from "@/utils/format";
import { caseQuestions, questionLines, splitOpenQuestions } from "@/utils/open-questions";
import { readableVars } from "@/utils/readable-vars";

/**
 * What a list must know of a case to open it here: a page that has only these
 * (the IA view) gets the rest of the header once the case is loaded.
 */
export type QuickViewItem = Pick<TestCaseListItem, "id" | "tcId" | "title" | "status" | "platform"> &
  Partial<Pick<TestCaseListItem, "module" | "subModule" | "testType" | "priority" | "polarity" | "isKey" | "site">>;

/** The parts of GET /api/test-cases/:id the quick view shows, as JSON gives them. */
type QuickCase = {
  id: string;
  tcId: string;
  title: string;
  module: { name: string };
  subModule: string | null;
  testType: TestCaseListItem["testType"];
  priority: TestCaseListItem["priority"];
  polarity: TestCaseListItem["polarity"];
  isKey: boolean;
  site: TestCaseListItem["site"];
  preconditions: string | null;
  steps: string | null;
  expectedResult: string | null;
  openQuestions: string | null;
  executions: {
    id: string;
    status: ExecutionStatus;
    executedAt: string;
    actualResult: string | null;
    comment: string | null;
    environmentName: string | null;
    tester: { name: string };
  }[];
  requirements: {
    requirementChangedAt: string | null;
    requirement: {
      id: string;
      code: string;
      title: string;
      openQuestions: string | null;
      doc: { title: string; version: number };
      status: "ACTIVE" | "REMOVED";
    };
  }[];
};

/**
 * A test case's text at a glance, beside the list: no page change, and the
 * arrows (or ← →) step through the cases on this page.
 */
export function TestCaseQuickView<T extends QuickViewItem>({
  projectId,
  items,
  openId,
  onOpenChange,
  canManage,
  onEdit,
  onResolved,
  listLabel = "on this page",
}: {
  projectId: string;
  /** The cases on this page, in the list's order. */
  items: T[];
  openId: string | null;
  onOpenChange: (id: string | null) => void;
  canManage: boolean;
  /** Without it there is no Edit button: the full page edits. */
  onEdit?: (testCase: T) => void;
  /**
   * With it, a case flagged after its requirement changed can be settled
   * here — still correct, or (its requirement removed) to the Trash — and
   * this is called after, to refresh the list.
   */
  onResolved?: (id: string) => void;
  /** After "3 of 12": what the cases are. */
  listLabel?: string;
}) {
  const [resolving, setResolving] = useState<"keep" | "trash" | null>(null);
  const [loaded, setLoaded] = useState<Record<string, QuickCase>>({});
  const [error, setError] = useState<string | null>(null);
  // The list was refreshed — after an edit, say: read the cases again.
  const [itemsSeen, setItemsSeen] = useState(items);
  if (items !== itemsSeen) {
    setItemsSeen(items);
    setLoaded({});
  }

  const index = openId ? items.findIndex((item) => item.id === openId) : -1;
  const item = index >= 0 ? items[index]! : null;
  const prev = index > 0 ? items[index - 1] : undefined;
  const next = index >= 0 && index < items.length - 1 ? items[index + 1] : undefined;
  const detail = openId ? loaded[openId] : undefined;

  useEffect(() => {
    if (!openId || loaded[openId]) return;
    let cancelled = false;
    setError(null);
    api
      .get<QuickCase>(`/api/test-cases/${openId}`)
      .then((testCase) => {
        if (!cancelled) setLoaded((current) => ({ ...current, [testCase.id]: testCase }));
      })
      .catch((reason) => {
        if (!cancelled) setError(errorMessage(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [openId, loaded]);

  const text = detail ? splitOpenQuestions(detail) : null;
  const questions =
    detail && text ? caseQuestions(text.openQuestions, detail.requirements.map(({ requirement }) => requirement)) : null;
  const openCount = questionLines(questions?.text).length;
  const latest = detail?.executions[0];
  const changed = detail?.requirements.filter((link) => link.requirementChangedAt) ?? [];
  const removedReqs = changed.filter((link) => link.requirement.status === "REMOVED");
  const fullPage = item ? `/projects/${projectId}/test-cases/${item.id}` : "#";
  // The list's own fields where it has them; the loaded case fills in the rest.
  const head = item && {
    module: item.module ?? detail?.module,
    subModule: item.subModule !== undefined ? item.subModule : (detail?.subModule ?? null),
    testType: item.testType ?? detail?.testType,
    priority: item.priority ?? detail?.priority,
    polarity: item.polarity ?? detail?.polarity,
    isKey: item.isKey ?? detail?.isKey,
    site: item.site !== undefined ? item.site : (detail?.site ?? null),
  };

  async function resolve(action: "keep" | "trash") {
    if (!item) return;
    setResolving(action);
    try {
      if (action === "keep") {
        await api.delete(`/api/test-cases/${item.id}/requirement-changes`);
        toast.success(`${item.tcId} marked still correct`);
      } else {
        await api.delete(`/api/test-cases/${item.id}`);
        toast.success(`${item.tcId} moved to the Trash`, { description: "It can be restored from there." });
      }
      setLoaded((current) => {
        const { [item.id]: _dropped, ...rest } = current;
        return rest;
      });
      onResolved?.(item.id);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setResolving(null);
    }
  }

  return (
    <Sheet open={item !== null} onOpenChange={(open) => !open && onOpenChange(null)}>
      <SheetContent
        className="flex w-full flex-col gap-0 p-0 sm:max-w-xl"
        onKeyDown={(event) => {
          // Not while typing somewhere in the panel.
          if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
          if (event.key === "ArrowLeft" && prev) onOpenChange(prev.id);
          if (event.key === "ArrowRight" && next) onOpenChange(next.id);
        }}
      >
        {item && (
          <>
            <SheetHeader className="space-y-2 border-b px-5 py-4 pr-12 text-left">
              <SheetDescription className="font-mono text-xs">
                {item.tcId}
                {head?.module && ` · ${head.module.name}`}
                {head?.subModule && ` › ${head.subModule}`}
              </SheetDescription>
              <SheetTitle className="text-base leading-snug">{item.title}</SheetTitle>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={item.status} />
                {head?.isKey && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                    <Star className="size-3.5 fill-amber-400 text-amber-500" aria-hidden />
                    Key case
                  </span>
                )}
                {head?.polarity && <PolarityBadge polarity={head.polarity} />}
                {head?.testType && <TestTypeBadge testType={head.testType} />}
                {head?.priority && <PriorityBadge priority={head.priority} />}
                <PlatformBadge platform={item.platform} site={head?.site ?? undefined} />
              </div>
            </SheetHeader>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
              {!detail && !error && (
                <div className="flex justify-center py-10">
                  <Loader2 className="size-5 animate-spin text-muted-foreground" />
                </div>
              )}
              {error && !detail && <p className="text-status-failed">{error}</p>}

              {detail && text && (
                <>
                  {changed.length > 0 && (
                    <div className="space-y-2 rounded-md border border-status-blocked/40 bg-status-blocked/5 px-3 py-2">
                      <p className="flex items-start gap-2 text-status-blocked">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                        <span>
                          {removedReqs.length > 0 &&
                            `${removedReqs.map((link) => link.requirement.code).join(", ")} ${removedReqs.length === 1 ? "was" : "were"} removed from the product. `}
                          {changed.length > removedReqs.length &&
                            `${changed
                              .filter((link) => link.requirement.status !== "REMOVED")
                              .map((link) => link.requirement.code)
                              .join(", ")} changed since this case was written. `}
                          {onResolved && canManage
                            ? removedReqs.length === changed.length && removedReqs.length === detail.requirements.length
                              ? "This case tests nothing else: move it to the Trash, or keep it if it still applies."
                              : "Check the case against the new text, then mark it still correct or edit it."
                            : "Open the full page to check it."}
                        </span>
                      </p>
                      {onResolved && canManage && (
                        <div className="flex flex-wrap gap-2 pl-6">
                          <Button size="sm" variant="outline" disabled={resolving !== null} onClick={() => void resolve("keep")}>
                            {resolving === "keep" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Check className="mr-1.5 size-3.5" />}
                            Still correct
                          </Button>
                          {removedReqs.length > 0 && (
                            <Button size="sm" variant="outline" disabled={resolving !== null} onClick={() => void resolve("trash")}>
                              {resolving === "trash" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Trash2 className="mr-1.5 size-3.5" />}
                              Move to Trash
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {!text.preconditions && !text.steps && !text.expectedResult ? (
                    <p className="text-muted-foreground">No preconditions, steps or expected result recorded.</p>
                  ) : (
                    <>
                      <Field label="Preconditions" value={readableVars(text.preconditions)} />
                      <Field label="Steps" value={readableVars(text.steps)} />
                      <Field
                        label="Expected result"
                        value={readableVars(text.expectedResult)}
                        badge={
                          openCount > 0 && (
                            // As on the full page: the questions are kept in its
                            // discussion; the check is not final while any is open.
                            <Link
                              href={`${fullPage}#open-questions`}
                              className="inline-flex items-center gap-1 rounded-full bg-status-blocked/10 px-2 py-0.5 normal-case tracking-normal text-status-blocked hover:underline"
                            >
                              <CircleHelp className="size-3" aria-hidden />
                              {openCount} open question{openCount === 1 ? "" : "s"}
                            </Link>
                          )
                        }
                      />
                    </>
                  )}

                  {detail.requirements.length > 0 && (
                    <Section label="Verifies requirements">
                      <ul className="space-y-1">
                        {detail.requirements.map(({ requirement, requirementChangedAt }) => (
                          <li key={requirement.id}>
                            <span className="font-mono text-xs">{requirement.code}</span> {requirement.title}
                            <span className="text-xs text-muted-foreground">
                              {" "}
                              · {requirement.doc.title} v{requirement.doc.version}
                            </span>
                            {requirement.status === "REMOVED" ? (
                              <span className="ml-1.5 text-xs font-medium text-status-failed">Removed</span>
                            ) : (
                              requirementChangedAt && (
                                <span className="ml-1.5 text-xs font-medium text-status-blocked">Changed</span>
                              )
                            )}
                          </li>
                        ))}
                      </ul>
                    </Section>
                  )}

                  <Section label="Latest result">
                    {latest ? (
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge status={latest.status} />
                          <span className="text-xs text-muted-foreground">
                            {latest.tester.name} · {formatDateTime(latest.executedAt)}
                            {latest.environmentName && ` · ${latest.environmentName}`}
                          </span>
                        </div>
                        {latest.actualResult && <p className="preserve-lines">{latest.actualResult}</p>}
                        {latest.comment && (
                          <p className="preserve-lines text-muted-foreground">{latest.comment}</p>
                        )}
                        {detail.executions.length > 1 && (
                          <p className="text-xs text-muted-foreground">
                            {detail.executions.length - 1} earlier result
                            {detail.executions.length === 2 ? "" : "s"} on the full page.
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-muted-foreground">Not run yet.</p>
                    )}
                  </Section>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t px-5 py-3">
              <Button
                variant="outline"
                size="icon"
                className="size-8"
                disabled={!prev}
                aria-label="Previous test case"
                title="Previous (←)"
                onClick={() => prev && onOpenChange(prev.id)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                className="size-8"
                disabled={!next}
                aria-label="Next test case"
                title="Next (→)"
                onClick={() => next && onOpenChange(next.id)}
              >
                <ChevronRight className="size-4" />
              </Button>
              <span className="text-xs text-muted-foreground">
                {index + 1} of {items.length} {listLabel}
              </span>
              <div className="ml-auto flex gap-2">
                {canManage && onEdit && (
                  <Button variant="outline" size="sm" onClick={() => onEdit(item)}>
                    <Pencil className="mr-1.5 size-3.5" />
                    Edit
                  </Button>
                )}
                <Button size="sm" asChild>
                  <Link href={fullPage}>
                    <ExternalLink className="mr-1.5 size-3.5" />
                    Open full page
                  </Link>
                </Button>
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Section({ label, badge, children }: { label: string; badge?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <h3 className="flex flex-wrap items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
        {badge}
      </h3>
      {children}
    </div>
  );
}

function Field({
  label,
  value,
  badge,
}: {
  label: string;
  value: string | null | undefined;
  badge?: React.ReactNode;
}) {
  if (!value) return null;
  return (
    <Section label={label} badge={badge}>
      <p className="preserve-lines">{value}</p>
    </Section>
  );
}
