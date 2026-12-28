"use client";

import type { MentionablePerson } from "@/utils/mentions";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ClaudeConnectionDialog } from "@/features/ai/components/claude-connection-dialog";
import type {
  AiJobDto,
  IaDto,
  Platform,
  PoQuestionDto,
  RunEnvironmentDto,
  RequirementDocDto,
  RequirementDto,
  TestCaseDraftDto,
} from "@wetestcase/dto";
import { ApiError, api, errorMessage } from "@/utils/api-client";

import { AiJobList, REQUIREMENT_JOBS_QUERY, isSubscriptionError } from "./ai-job-list";
import { CoverageDialog } from "./coverage-dialog";
import { DocumentsPanel, type CheckState } from "./documents-panel";
import { DraftsPanel } from "./drafts-panel";
import { ExploreAppDialog, type SignInCase } from "./explore-app-dialog";
import { ImpactDialog } from "./impact-dialog";
import { RequirementsPanel } from "./requirements-panel";
import type { Focus, PoContext } from "./po-questions";

export type StartAi = (start: () => Promise<AiJobDto>) => Promise<boolean>;

const POLL_MS = 3000;

function isActive(job: AiJobDto) {
  return job.status === "QUEUED" || job.status === "RUNNING";
}

/**
 * Everything on the requirements page below the stats.
 *
 * Owns the two things every panel shares: the AI jobs (polled while any is
 * running, with a refresh of the page's data when one finishes) and the
 * "connect your Claude subscription" detour, which re-runs the action that
 * needed it once the person has connected.
 */
export function RequirementsWorkspace({
  projectId,
  projectVersion,
  docs,
  requirements,
  ia,
  drafts,
  jobs: initialJobs,
  platforms,
  canManage,
  canVerify = false,
  environments,
  signInCases,
  openExplore = false,
  openGenerate = false,
  questions,
  po,
  focus,
  showUnverified = false,
  people = [],
  moduleNames = [],
  hasTestCases = false,
}: {
  projectId: string;
  /** To tell when an uploaded IA sheet is for another version. */
  projectVersion: string | null;
  docs: RequirementDocDto[];
  requirements: RequirementDto[];
  /** The project's IA, and the proposal waiting for review. */
  ia: IaDto;
  drafts: TestCaseDraftDto[];
  jobs: AiJobDto[];
  platforms: Platform[];
  canManage: boolean;
  /** A PO or an admin, who verifies requirements. */
  canVerify?: boolean;
  environments: RunEnvironmentDto[];
  signInCases: SignInCase[];
  /** Arrived with ?explore=1: open "Explore the app" straight away. */
  openExplore?: boolean;
  /** Arrived with ?generate=ia, from the IA page: open Generate IA under Documents. */
  openGenerate?: boolean;
  /** Questions for the PO about requirements and pending drafts. */
  questions: PoQuestionDto[];
  po: PoContext;
  focus?: Focus;
  /** Opened from a reminder to verify: the requirements tab, filtered to those waiting. */
  showUnverified?: boolean;
  /** Who a message can @mention: those who can open the project. */
  people?: MentionablePerson[];
  /** The project's modules, for telling a draft group's new module from an existing one. */
  moduleNames?: string[];
  /** The project has test cases a new document could change. */
  hasTestCases?: boolean;
}) {
  const router = useRouter();
  const [jobs, setJobs] = useState(initialJobs);
  const [tab, setTab] = useState(
    focus?.tab ??
      (showUnverified ? "requirements" : undefined) ??
      (openGenerate
        ? "documents"
        : openExplore || drafts.length > 0
        ? "drafts"
        : openGenerate || docs.length === 0 || ia.proposal || requirements.length === 0
          ? "documents"
          : "requirements"),
  );
  // A notification opened while already on this page changes only the URL.
  const focusTab = focus?.tab;
  const focusId = focus?.id;
  // A notification, or a [code] in an Ask AI answer, changes only the URL.
  useEffect(() => {
    if (focusTab) setTab(focusTab);
  }, [focusTab, focusId]);
  useEffect(() => {
    if (showUnverified) setTab("requirements");
  }, [showUnverified]);
  const shownFocus = focus;
  /** The IA has a page of its own. */
  const iaHref = `/projects/${projectId}/requirements/ia`;
  const openIa = () => router.push(iaHref);
  // Opened from the test case list's "Explore the app" (?explore=1); exploring needs a Web platform.
  const [exploreOpen, setExploreOpen] = useState(openExplore && platforms.includes("WEB"));
  const [connectOpen, setConnectOpen] = useState(false);
  /** The document whose impact on the test cases is open. */
  const [impactOf, setImpactOf] = useState<string | null>(null);
  /** The document whose test coverage is open. */
  const [coverageOf, setCoverageOf] = useState<string | null>(null);
  const retryRef = useRef<(() => void) | null>(null);

  // Server data changed (router.refresh) — take its job list as the new truth.
  useEffect(() => setJobs(initialJobs), [initialJobs]);

  // Read by the poll, which must compare against the latest list without
  // restarting its timer each time the list changes.
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  const anyActive = jobs.some(isActive);

  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(async () => {
      let next: AiJobDto[];
      try {
        next = await api.get<AiJobDto[]>(`/api/projects/${projectId}/ai-jobs?${REQUIREMENT_JOBS_QUERY}`);
      } catch {
        return; // A missed poll is retried on the next tick.
      }

      const wasActive = new Set(
        jobsRef.current.filter(isActive).map((job) => job.id),
      );
      const finished = next.filter(
        (job) => wasActive.has(job.id) && !isActive(job),
      );
      jobsRef.current = next;
      setJobs(next);

      for (const job of finished) {
        if (job.status === "SUCCEEDED") {
          const action =
            job.kind === "DRAFT_IA"
              ? { label: "Open IA", onClick: openIa }
              : job.kind === "CHECK_IMPACT" && job.docId
                ? { label: "Review", onClick: () => setImpactOf(job.docId) }
                : job.kind === "CHECK_COVERAGE" && job.docId
                  ? { label: "Open", onClick: () => setCoverageOf(job.docId) }
                  : undefined;
          toast.success(job.summary ?? "Done", action ? { action } : undefined);
          if (job.kind === "GENERATE_TEST_CASES" || job.kind === "EXPLORE_APP") setTab("drafts");
          if (job.kind === "EXTRACT_REQUIREMENTS") setTab("requirements");
        } else {
          toast.error(job.error ?? "The AI job failed");
        }
      }
      if (finished.length > 0) router.refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, projectId, router]);

  /**
   * Start an AI job. A missing subscription opens the connect dialog and
   * retries on success, so the person never has to find the button again.
   */
  const startAi: StartAi = useCallback(async (start) => {
    try {
      const job = await start();
      setJobs((previous) => [job, ...previous.filter((j) => j.id !== job.id)]);
      toast.message("The AI is working on it — you can keep using the page.");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        retryRef.current = () => void startAi(start);
        setConnectOpen(true);
      } else {
        toast.error(errorMessage(error));
      }
      return false;
    }
  }, []);

  /**
   * Start a failed job over. When the subscription was the problem, connect
   * it first — the same request would only be refused again.
   */
  const retryJob = useCallback(
    async (job: AiJobDto) => {
      const start = () => api.post<AiJobDto>(`/api/ai-jobs/${job.id}/retry`);
      if (isSubscriptionError(job.error)) {
        retryRef.current = () => void startAi(start);
        setConnectOpen(true);
        return;
      }
      await startAi(start);
    },
    [startAi],
  );

  /** Stop a queued or running job. What it saved before stopping stays. */
  const cancelJob = useCallback(
    async (job: AiJobDto) => {
      try {
        const cancelled = await api.post<AiJobDto>(`/api/ai-jobs/${job.id}/cancel`);
        // Off the active list at once, so the poll does not report it as a failure.
        setJobs((previous) => previous.map((j) => (j.id === cancelled.id ? cancelled : j)));
        toast.message(`${job.kind === "EXPLORE_APP" ? "Exploring" : "The AI job"} was cancelled`);
        // Earlier batches or parts may have been saved before it stopped.
        router.refresh();
      } catch (error) {
        toast.error(errorMessage(error));
      }
    },
    [router],
  );

  const activeDocIds = new Set(
    jobs.filter((job) => isActive(job) && job.kind === "EXTRACT_REQUIREMENTS" && job.docId).map((job) => job.docId!),
  );
  /** Documents with a check of this kind going, and whether it runs or waits behind the person's other jobs. */
  const checksOf = (kind: AiJobDto["kind"]) =>
    new Map<string, CheckState>(
      jobs.flatMap((job) =>
        isActive(job) && job.kind === kind && job.docId ? [[job.docId, job.status === "QUEUED" ? "waiting" : "running"]] : [],
      ),
    );
  const generating = jobs.some(
    (job) => isActive(job) && job.kind === "GENERATE_TEST_CASES",
  );
  const draftingIa = jobs.some((job) => isActive(job) && job.kind === "DRAFT_IA");
  const activeRequirementCount = requirements.filter((req) => req.status === "ACTIVE").length;
  /** The IA page asked to (re)generate the IA (?generate=ia): done under Documents, with the dialog open. */
  // From the IA page's "Generate IA" (?generate=ia): the dialog opens here, under Documents.
  const [generateRequest, setGenerateRequest] = useState<object | null>(openGenerate ? {} : null);

  return (
    <div className="space-y-4">
      <AiJobList
        projectId={projectId}
        jobs={jobs}
        onRetry={canManage ? retryJob : undefined}
        onCancel={canManage ? cancelJob : undefined}
        onReviewImpact={canManage ? setImpactOf : undefined}
        onOpenCoverage={canManage ? setCoverageOf : undefined}
      />

      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* The three steps, in order: documents and the IA built from them, requirements to test, test cases out. */}
          <TabsList data-tour="req-tabs">
            <TabsTrigger value="documents">
              <StepNumber n={1} />
              Documents ({docs.filter((doc) => !doc.iaManaged).length})
              {ia.proposal && (
                <span
                  className="ml-1.5 rounded-full bg-primary px-1.5 text-xs text-primary-foreground"
                  title="IA changes waiting for review on the IA page"
                >
                  {ia.proposal.changes.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="requirements">
              <StepNumber n={2} />
              Requirements ({activeRequirementCount})
            </TabsTrigger>
            <TabsTrigger value="drafts">
              <StepNumber n={3} />
              Test case drafts
              {drafts.length > 0 && (
                <span className="ml-1.5 rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                  {drafts.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="documents" className="mt-4">
          <DocumentsPanel
            projectId={projectId}
            projectVersion={projectVersion}
            docs={docs}
            canManage={canManage}
            activeDocIds={activeDocIds}
            impactChecks={checksOf("CHECK_IMPACT")}
            hasTestCases={hasTestCases}
            onOpenImpact={setImpactOf}
            coverageChecks={checksOf("CHECK_COVERAGE")}
            onOpenCoverage={setCoverageOf}
            startAi={startAi}
            onIaImported={openIa}
            hasIa={ia.current !== null || ia.proposal !== null}
            onOpenIa={openIa}
            drafting={draftingIa}
            generateRequest={generateRequest}
            onGenerateRequestHandled={() => setGenerateRequest(null)}
            outdatedSources={ia.outdatedSources}
            iaGoBackTo={ia.goBackTo}
            iaProposalWaiting={ia.proposal !== null}
            iaChangesWaiting={ia.proposal?.changes.length ?? 0}
          />
        </TabsContent>

        <TabsContent value="requirements" className="mt-4">
          <RequirementsPanel
            projectId={projectId}
            docs={docs}
            requirements={requirements}
            platforms={platforms}
            canManage={canManage}
            canVerify={canVerify}
            generating={generating}
            startAi={startAi}
            onOpenDocuments={() => setTab("documents")}
            questions={questions.filter((question) => question.requirementId)}
            po={po}
            focusId={shownFocus?.tab === "requirements" ? shownFocus.id : undefined}
            showUnverified={showUnverified}
            people={people}
          />
        </TabsContent>

        <TabsContent value="drafts" className="mt-4">
          <DraftsPanel
            projectId={projectId}
            drafts={drafts}
            platforms={platforms}
            canManage={canManage}
            onOpenRequirements={() => setTab("requirements")}
            questions={questions.filter((question) => question.draftId)}
            po={po}
            focusId={shownFocus?.tab === "drafts" ? shownFocus.id : undefined}
            moduleNames={moduleNames}
            canAccept={canVerify}
          />
        </TabsContent>
      </Tabs>

      <ImpactDialog projectId={projectId} docId={impactOf} onClose={() => setImpactOf(null)} startAi={startAi} />

      <CoverageDialog
        projectId={projectId}
        docId={coverageOf}
        onClose={() => setCoverageOf(null)}
        onOpenImpact={(docId) => {
          setCoverageOf(null);
          setImpactOf(docId);
        }}
        startAi={startAi}
      />

      <ExploreAppDialog
        projectId={projectId}
        environments={environments}
        signInCases={signInCases}
        open={exploreOpen}
        onOpenChange={setExploreOpen}
        startAi={startAi}
      />

      <ClaudeConnectionDialog
        open={connectOpen}
        onOpenChange={(open) => {
          setConnectOpen(open);
          if (!open) retryRef.current = null;
        }}
        onConnected={() => {
          const retry = retryRef.current;
          retryRef.current = null;
          retry?.();
        }}
      />
    </div>
  );
}

/** The step a tab is in the flow: documents and IA, requirements, test cases. */
function StepNumber({ n }: { n: number }) {
  return (
    <span className="mr-1.5 inline-flex size-4 items-center justify-center rounded-full bg-muted-foreground/15 text-[10px] font-semibold">
      {n}
    </span>
  );
}
