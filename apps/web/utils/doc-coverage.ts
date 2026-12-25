import type { CoverageStatus } from "@wetestcase/dto";

/**
 * A document's coverage, as its CHECK_COVERAGE job keeps it. Which cases still
 * exist changes after the check, so a point's status is worked out on reading.
 */

export type StoredMatch = {
  testCaseId: string;
  /** Of the case's text when checked, to tell a later edit. */
  textHash: string;
  /** It checks the whole point by itself. */
  full: boolean;
  /** What of the point it leaves unchecked. */
  missing: string;
};

export type StoredPoint = {
  id: string;
  section: string | null;
  text: string;
  quote: string | null;
  matches: StoredMatch[];
  /** Several cases check a part each: whether they cover the point together. */
  together: { full: boolean; missing: string } | null;
};

export type StoredCoverage = {
  docVersion: number;
  checked: number;
  /** When the cases were read. */
  readAt: string;
  points: StoredPoint[];
};

/** How far the cases that still exist cover a point, and what they leave out. */
export function pointCoverage(
  point: Pick<StoredPoint, "matches" | "together">,
  alive: { has(id: string): boolean },
): { status: CoverageStatus; missing: string } {
  const matches = point.matches.filter((match) => alive.has(match.testCaseId));
  if (matches.length === 0) return { status: "MISSING", missing: "" };
  if (matches.some((match) => match.full)) return { status: "COVERED", missing: "" };
  // Judged on all of them: with one gone, the parts no longer add up.
  if (point.together && matches.length === point.matches.length) {
    return point.together.full
      ? { status: "COVERED", missing: "" }
      : { status: "PARTLY", missing: point.together.missing };
  }
  return { status: "PARTLY", missing: matches.length === 1 ? matches[0]!.missing : "" };
}
