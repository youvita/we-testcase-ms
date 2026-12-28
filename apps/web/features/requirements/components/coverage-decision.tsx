"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDebounce } from "@/hooks/use-debounce";
import type { Paginated, TestCaseListItem } from "@/types";
import { api, errorMessage } from "@/utils/api-client";
import type { CoveragePointDto } from "@wetestcase/dto";

/** What a person answers for a point; the dialog adds which check and point. */
export type PointAnswer = { action: "link"; testCaseId: string } | { action: "not_needed" } | { action: "needs_test" } | { action: "undo" };

const DONE = { LINKED: "Linked", NOT_NEEDED: "Marked as not needed", NEEDS_TEST: "Marked as needing a test" } as const;

/**
 * A person's answer over the AI's: the test case that checks a point it says
 * needs a test, or that it needs none; and that one does need a test which the
 * AI leaves to developers. Under it, who answered and a way back.
 */
export function PointDecision({
  projectId,
  point,
  disabled,
  onAnswer,
}: {
  projectId: string;
  point: CoveragePointDto;
  disabled: boolean;
  onAnswer: (answer: PointAnswer) => Promise<void>;
}) {
  const [linking, setLinking] = useState(false);
  const [saving, setSaving] = useState(false);

  async function answer(value: PointAnswer) {
    setSaving(true);
    try {
      await onAnswer(value);
      setLinking(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const note = point.decision && (
    <p className="mt-2 text-xs text-muted-foreground">
      {DONE[point.decision.action]} by {point.decision.byName} ·{" "}
      <button
        type="button"
        className="underline hover:text-foreground disabled:opacity-50"
        disabled={disabled || saving}
        onClick={() => void answer({ action: "undo" })}
      >
        Undo
      </button>
    </p>
  );
  if (point.developerOnly && !disabled) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="mt-2"
        disabled={saving}
        title="The AI is wrong: a tester can check this"
        onClick={() => void answer({ action: "needs_test" })}
      >
        QA should test this
      </Button>
    );
  }
  if (point.status !== "NEEDS_TEST" || disabled) return note;
  if (linking) {
    return (
      <CaseSearch
        projectId={projectId}
        saving={saving}
        onPick={(testCaseId) => void answer({ action: "link", testCaseId })}
        onCancel={() => setLinking(false)}
      />
    );
  }
  return (
    <>
      {note}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={saving}
          title="You already have a test case that checks this"
          onClick={() => setLinking(true)}
        >
          Link test case
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={saving}
          title="QA does not have to test this"
          onClick={() => void answer({ action: "not_needed" })}
        >
          Not needed
        </Button>
      </div>
    </>
  );
}

/** Shown in the row itself: a popover inside a dialog cannot be scrolled. */
function CaseSearch({
  projectId,
  saving,
  onPick,
  onCancel,
}: {
  projectId: string;
  saving: boolean;
  onPick: (testCaseId: string) => void;
  onCancel: () => void;
}) {
  const [search, setSearch] = useState("");
  const query = useDebounce(search.trim());
  const [found, setFound] = useState<Paginated<TestCaseListItem> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    const params = new URLSearchParams({ search: query, pageSize: "20" });
    api
      .get<Paginated<TestCaseListItem>>(`/api/projects/${projectId}/test-cases?${params}`)
      .then((page) => current && setFound(page))
      .catch((err) => current && setError(errorMessage(err)));
    return () => {
      current = false;
    };
  }, [projectId, query]);

  return (
    <div className="mt-2 space-y-2 rounded-md border p-2">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          data-own-escape
          className="h-8"
          value={search}
          placeholder="Search by TC ID or title"
          aria-label="Search test cases"
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            // The dialog leaves this one alone (data-own-escape).
            if (event.key === "Escape") onCancel();
          }}
        />
        <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {!found && !error && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
      {found && (
        <ul className="max-h-48 overflow-y-auto">
          {found.items.map((testCase) => (
            <li key={testCase.id}>
              <button
                type="button"
                className="flex w-full gap-2 rounded px-2 py-1 text-left hover:bg-muted disabled:opacity-50"
                disabled={saving}
                onClick={() => onPick(testCase.id)}
              >
                <span className="shrink-0 font-mono text-xs leading-5 text-muted-foreground">{testCase.tcId}</span>
                <span className="min-w-0 flex-1">{testCase.title}</span>
              </button>
            </li>
          ))}
          {found.items.length === 0 && <li className="px-2 py-1 text-muted-foreground">No test case found.</li>}
          {found.total > found.items.length && (
            <li className="px-2 py-1 text-xs text-muted-foreground">
              Showing {found.items.length} of {found.total}. Search to narrow it down.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
