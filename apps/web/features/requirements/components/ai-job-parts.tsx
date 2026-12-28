"use client";

import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";

import type { AiJobDto, ExploreAppResult } from "@wetestcase/dto";

/** What the AI job card on the Requirements page and its history share. */

export { isActive, isCancelled, isFixed, isSuperseded, mergeNewestFirst } from "@/utils/ai-job";

export const KIND_LABELS: Record<AiJobDto["kind"], string> = {
  EXTRACT_REQUIREMENTS: "Reading document",
  GENERATE_TEST_CASES: "Drafting test cases",
  WRITE_SCRIPT: "Writing a script",
  TRIAGE_FAILURE: "Explaining a failure",
  EXPLORE_APP: "Exploring the app",
  GENERATE_FRD: "Writing an FRD",
  SUGGEST_CASE_UPDATE: "Updating a case from a PO answer",
  DRAFT_IA: "Drafting the IA",
  LINK_CASES_TO_IA: "Matching test cases to the IA",
  CHECK_IMPACT: "Checking which test cases a document changes, and what they cover",
  SUGGEST_KEY_CASES: "Suggesting key test cases",
  CHECK_COVERAGE: "Checking a document's test coverage",
};

/** The bridge's answer when the subscription token is missing or refused. */
export function isSubscriptionError(error: string | null): boolean {
  return /subscription/i.test(error ?? "");
}

export function JobIcon({ status }: { status: AiJobDto["status"] }) {
  const className = "mt-0.5 size-4 shrink-0";
  switch (status) {
    case "RUNNING":
      return <Loader2 className={`${className} animate-spin text-primary`} />;
    case "QUEUED":
      return <Clock className={`${className} text-muted-foreground`} />;
    case "SUCCEEDED":
      return <CheckCircle2 className={`${className} text-status-passed`} />;
    case "FAILED":
      return <XCircle className={`${className} text-status-failed`} />;
  }
}

/** What Claude noticed while exploring that is not a test case. */
export function Observations({ result }: { result: ExploreAppResult | null }) {
  if (!result?.observations.length) return null;
  return (
    <div className="text-xs">
      <p className="font-medium text-foreground">The AI also noticed</p>
      <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
        {result.observations.map((note, index) => (
          <li key={index}>{note}</li>
        ))}
      </ul>
    </div>
  );
}
