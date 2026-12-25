import type { AiJobDto, AiJobOutcome } from "@wetestcase/dto";

/**
 * Plain facts about AI jobs, for the job card, its history page and the
 * service that pages through that history.
 */

/** The kinds of AI job the Requirements page shows, and its history lists. */
export const REQUIREMENT_JOB_KINDS = ["EXTRACT_REQUIREMENTS", "GENERATE_TEST_CASES", "EXPLORE_APP", "DRAFT_IA", "CHECK_IMPACT", "CHECK_COVERAGE"] as const;

/** How a cancelled job's error starts. See cancelJob and stopQueuedJobs. */
export const CANCELLED_PREFIXES = ["Cancelled by ", "Stopped before it started"] as const;

type Job = Pick<AiJobDto, "kind" | "status" | "error" | "createdAt" | "docId" | "targets">;

export function isActive(job: Pick<AiJobDto, "status">): boolean {
  return job.status === "QUEUED" || job.status === "RUNNING";
}

/** Stopped by a person (or before it started), not failed. See cancelJob and stopQueuedJobs. */
export function isCancelled(job: Pick<AiJobDto, "status" | "error">): boolean {
  return job.status === "FAILED" && CANCELLED_PREFIXES.some((prefix) => (job.error ?? "").startsWith(prefix));
}

/** Both lists, one row per job, newest first. */
export function mergeNewestFirst(primary: AiJobDto[], extra: AiJobDto[]): AiJobDto[] {
  const byId = new Map(extra.map((job) => [job.id, job]));
  for (const job of primary) byId.set(job.id, job);
  return Array.from(byId.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** `later` set out to do at least everything `job` did. */
function covers(later: Job, job: Job): boolean {
  if (later.kind !== job.kind || later.createdAt <= job.createdAt) return false;
  // Kinds without targets fall back to the document, as before targets existed.
  if (job.targets.length === 0) return later.docId === job.docId;
  return job.targets.every((target) => later.targets.includes(target));
}

/** Started again already, whatever came of it. */
export function isSuperseded(job: Job, jobs: Job[]): boolean {
  return jobs.some((later) => covers(later, job));
}

/** A later run did the same work and succeeded. */
export function isFixed(job: Job, jobs: Job[]): boolean {
  return jobs.some((later) => later.status === "SUCCEEDED" && covers(later, job));
}

/** How it ended, as the history filters it. */
export function outcomeOf(job: Pick<AiJobDto, "status" | "error">): AiJobOutcome {
  if (isActive(job)) return "ACTIVE";
  if (isCancelled(job)) return "CANCELLED";
  return job.status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED";
}
