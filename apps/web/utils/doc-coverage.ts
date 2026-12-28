/** How far the cases cover a point. The page shows MISSING and PARTLY alike, as "Needs a test". */
export type PointStatus = "MISSING" | "PARTLY" | "COVERED" | "NOT_NEEDED";

/**
 * A document's coverage, as the job that checked it keeps it: a
 * CHECK_COVERAGE job as its whole result, a CHECK_IMPACT job beside its
 * suggestions. Which cases still exist, and which suggestions were accepted,
 * changes after the check, so a point's status is worked out on reading.
 */

export type StoredMatch = {
  testCaseId: string;
  /** Of the case's text when checked, to tell a later edit. */
  textHash: string;
  /** It checks the whole point by itself. */
  full: boolean;
  /** What of the point it leaves unchecked. */
  missing: string;
  /** Holds only once this suggestion of the same check is accepted. */
  suggestion?: {
    itemId: string;
    /** UPDATE: hash of the text as it was, when that already checks as much; else null. */
    beforeHash: string | null;
    /** ADD: a case that does not exist yet, so `testCaseId` is empty. */
    isNew: boolean;
  };
};

type Verdict = { full: boolean; missing: string };

/** A person's own answer for a point. It counts over what the AI matched. */
export type StoredDecision = { byName: string; at: string } & (
  | { action: "LINKED"; testCaseId: string; /** Of the case's text when linked. */ textHash: string }
  | { action: "NOT_NEEDED" }
  /** Over the AI's `developerOnly`. */
  | { action: "NEEDS_TEST" }
);

export type StoredPoint = {
  id: string;
  section: string | null;
  text: string;
  quote: string | null;
  matches: StoredMatch[];
  /** Several existing cases check a part each: whether they cover the point together. */
  together: Verdict | null;
  /** The same with the suggested new cases among them. */
  withNew?: Verdict | null;
  decision?: StoredDecision | null;
  /** Why nothing a tester sees would show it is wrong: it needs no test case. */
  developerOnly?: string;
  /** The AI took its second look (secondLook in ai-doc-check.service.ts). */
  looked?: boolean;
};

export type StoredCoverage = {
  docVersion: number;
  checked: number;
  /** When the cases were read. */
  readAt: string;
  points: StoredPoint[];
  /**
   * Hashes of the text each case was judged by, by case id, so the next check
   * reads only what is new or edited. Absent on older checks.
   */
  read?: Record<string, string[]>;
  /** CHECK_COVERAGE: the impact check whose waiting suggestions its matches depend on. */
  impactJobId?: string;
};

/** What became of the suggestions a match can depend on. */
export type SuggestionState = {
  decision: { action: "ACCEPTED" | "SKIPPED" } | null;
  /** ADD, once accepted: its draft in Test case drafts, if it is still there. */
  draft: { status: "PENDING" | "ACCEPTED" | "REJECTED"; testCaseId: string | null } | null;
};

/** What a match still waits for: a decision on its suggestion, or on the draft that made. */
export type Waiting = "SUGGESTION" | "DRAFT";

export type SettledMatch = StoredMatch & { counts: boolean; waiting: Waiting | null };
export type SettledPoint = Omit<StoredPoint, "matches"> & { matches: SettledMatch[] };

function settle(match: StoredMatch, states: Map<string, SuggestionState>, exists: { has(id: string): boolean }): SettledMatch {
  const { suggestion } = match;
  if (!suggestion) return { ...match, counts: exists.has(match.testCaseId), waiting: null };

  const state = states.get(suggestion.itemId);
  const accepted = state?.decision?.action === "ACCEPTED";
  if (suggestion.isNew) {
    const testCaseId = (accepted && state?.draft?.testCaseId) || "";
    const waiting = !state?.decision ? "SUGGESTION" : accepted && state.draft?.status === "PENDING" ? "DRAFT" : null;
    return { ...match, testCaseId, counts: exists.has(testCaseId), waiting };
  }
  const there = exists.has(match.testCaseId);
  if (accepted) return { ...match, counts: there, waiting: null };
  const { beforeHash } = suggestion;
  return {
    ...match,
    textHash: beforeHash ?? match.textHash,
    counts: there && beforeHash !== null,
    // One that already checks it gains the point nothing.
    waiting: there && beforeHash === null && !state?.decision ? "SUGGESTION" : null,
  };
}

/** The points with each match as it stands now. A link to a case that is gone no longer counts. */
export function settlePoints(
  points: StoredPoint[],
  states: Map<string, SuggestionState>,
  exists: { has(id: string): boolean },
): SettledPoint[] {
  return points.map((point) => ({
    ...point,
    matches: point.matches.map((match) => settle(match, states, exists)),
    decision: point.decision?.action === "LINKED" && !exists.has(point.decision.testCaseId) ? null : point.decision,
  }));
}

/** How far the cases that count cover a point, and what they leave out. */
export function pointCoverage(
  point: Pick<SettledPoint, "together" | "withNew" | "decision" | "developerOnly"> & {
    matches: Pick<SettledMatch, "counts" | "full" | "missing" | "suggestion">[];
  },
): { status: PointStatus; missing: string } {
  const action = point.decision?.action;
  if (action === "LINKED") return { status: "COVERED", missing: "" };
  if (action === "NOT_NEEDED") return { status: "NOT_NEEDED", missing: "" };
  const found = matchedCoverage(point);
  return found.status !== "COVERED" && point.developerOnly && action !== "NEEDS_TEST"
    ? { status: "NOT_NEEDED", missing: "" }
    : found;
}

function matchedCoverage(point: Parameters<typeof pointCoverage>[0]): { status: PointStatus; missing: string } {
  const matches = point.matches.filter((match) => match.counts);
  if (matches.length === 0) return { status: "MISSING", missing: "" };
  if (matches.some((match) => match.full)) return { status: "COVERED", missing: "" };
  // Judged on all of them: with one gone, the parts no longer add up.
  const existing = point.matches.filter((match) => !match.suggestion?.isNew);
  const verdict =
    (matches.length === point.matches.length ? point.withNew : null) ??
    (existing.every((match) => match.counts) ? point.together : null);
  if (verdict) return verdict.full ? { status: "COVERED", missing: "" } : { status: "PARTLY", missing: verdict.missing };
  return { status: "PARTLY", missing: matches.length === 1 ? matches[0]!.missing : "" };
}

/** A point's coverage were every suggestion of its check accepted. */
export const plannedCoverage = (point: StoredPoint) =>
  pointCoverage({ ...point, matches: point.matches.map((match) => ({ ...match, counts: true })) });

export const needsTest = (status: PointStatus) => status === "MISSING" || status === "PARTLY";

/** Points covered, of those that need a test. */
export function countCovered(statuses: PointStatus[]): { covered: number; total: number } {
  return {
    covered: statuses.filter((status) => status === "COVERED").length,
    total: statuses.filter((status) => status !== "NOT_NEEDED").length,
  };
}

/**
 * Puts a person's answers on points listed anew, where the AI words them
 * differently: on the point with the same text, or else the only one with the
 * same quote from the document.
 */
export function carryDecisions(before: StoredPoint[], points: StoredPoint[]): void {
  const plain = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const only = (list: StoredPoint[], quote: string) => {
    const same = quote ? list.filter((point) => plain(point.quote) === quote) : [];
    return same.length === 1 ? same[0] : undefined;
  };
  for (const old of before) {
    if (!old.decision) continue;
    const quote = plain(old.quote);
    const point =
      points.find((one) => plain(one.text) === plain(old.text)) ?? (only(before, quote) ? only(points, quote) : undefined);
    if (point && !point.decision) point.decision = old.decision;
  }
}
