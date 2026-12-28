import type { CoverageStatus } from "@wetestcase/dto";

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

/** The points with each match as it stands now. */
export function settlePoints(
  points: StoredPoint[],
  states: Map<string, SuggestionState>,
  exists: { has(id: string): boolean },
): SettledPoint[] {
  return points.map((point) => ({ ...point, matches: point.matches.map((match) => settle(match, states, exists)) }));
}

/** How far the cases that count cover a point, and what they leave out. */
export function pointCoverage(
  point: Pick<SettledPoint, "together" | "withNew"> & {
    matches: Pick<SettledMatch, "counts" | "full" | "missing" | "suggestion">[];
  },
): { status: CoverageStatus; missing: string } {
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
