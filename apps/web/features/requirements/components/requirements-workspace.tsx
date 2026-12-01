"use client";

import type { MentionablePerson } from "@/utils/mentions";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ClaudeConnectionDialog } from "@/features/ai/components/claude-connection-dialog";
import type {
  AiJobDto,
  Platform,
  PoQuestionDto,
  RunEnvironmentDto,
  RequirementDocDto,
  RequirementDto,
  TestCaseDraftDto,
} from "@wetestcase/dto";
import { ApiError, api, errorMessage } from "@/utils/api-client";

import { AiJobList, REQUIREMENT_JOBS_QUERY, isSubscriptionError } from "./ai-job-list";
import { DocumentsPanel } from "./documents-panel";
import { DraftsPanel } from "./drafts-panel";
import { ExploreAppDialog, type SignInCase } from "./explore-app-dialog";
import { RequirementsChat } from "./requirements-chat";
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
  projectName,
  docs,
  requirements,
  drafts,
  jobs: initialJobs,
  platforms,
  canManage,
  canVerify = false,
  environments,
  signInCases,
  openExplore = false,
  questions,
  po,
  focus,
  showUnverified = false,
  people = [],
  moduleNames = [],
}: {
  projectId: string;
  projectName: string;
  docs: RequirementDocDto[];
  requirements: RequirementDto[];
  drafts: TestCaseDraftDto[];
  jobs: AiJobDto[];
  platforms: Platform[];
  canManage: boolean;
  /** An admin — the PO — who verifies requirements. */
  canVerify?: boolean;
  environments: RunEnvironmentDto[];
  signInCases: SignInCase[];
  /** Arrived with ?explore=1: open "Explore the app" straight away. */
  openExplore?: boolean;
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
}) {
  const router = useRouter();
  const [jobs, setJobs] = useState(initialJobs);
  const [tab, setTab] = useState(
    focus?.tab ??
      (showUnverified ? "requirements" : undefined) ??
      (openExplore || drafts.length > 0 ? "drafts" : docs.length === 0 ? "documents" : "requirements"),
  );
  // A notification opened while already on this page changes only the URL.
  const focusTab = focus?.tab;
  const focusId = focus?.id;
  // A [code] clicked in the chat; a notification opened later takes over.
  const [chatFocus, setChatFocus] = useState<Focus | undefined>(undefined);
  useEffect(() => {
    if (focusTab) setTab(focusTab);
    setChatFocus(undefined);
  }, [focusTab, focusId]);
  useEffect(() => {
    if (showUnverified) setTab("requirements");
  }, [showUnverified]);
  const shownFocus = chatFocus ?? focus;
  const [chatOpen, setChatOpen] = useState(false);
  const canChat = canManage || canVerify;
  const focusFromChat = useCallback((id: string) => {
    setTab("requirements");
    // Cleared first so clicking the same code again goes back to it.
    setChatFocus(undefined);
    requestAnimationFrame(() => setChatFocus({ tab: "requirements", id }));
  }, []);
  const [exploreOpen, setExploreOpen] = useState(openExplore);
  const canExplore = platforms.includes("WEB");
  const [connectOpen, setConnectOpen] = useState(false);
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
          toast.success(job.summary ?? "Done");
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
    jobs.filter((job) => isActive(job) && job.docId).map((job) => job.docId!),
  );
  const generating = jobs.some(
    (job) => isActive(job) && job.kind === "GENERATE_TEST_CASES",
  );

  return (
    <div className="space-y-4">
      <AiJobList
        projectId={projectId}
        jobs={jobs}
        onRetry={canManage ? retryJob : undefined}
        onCancel={canManage ? cancelJob : undefined}
      />

      <Tabs value={tab} onValueChange={setTab}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList data-tour="req-tabs">
            <TabsTrigger value="requirements">
              Requirements ({requirements.filter((req) => req.status === "ACTIVE").length})
            </TabsTrigger>
            <TabsTrigger value="drafts">
              Review drafts
              {drafts.length > 0 && (
                <span className="ml-1.5 rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                  {drafts.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="documents">Documents ({docs.length})</TabsTrigger>
          </TabsList>
          {canChat && requirements.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => setChatOpen(true)} data-tour="req-ask-ai">
              <Sparkles className="mr-2 size-4" /> Ask AI
            </Button>
          )}
        </div>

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
            onExplore={canExplore ? () => setExploreOpen(true) : undefined}
            onOpenRequirements={() => setTab("requirements")}
            questions={questions.filter((question) => question.draftId)}
            po={po}
            focusId={shownFocus?.tab === "drafts" ? shownFocus.id : undefined}
            moduleNames={moduleNames}
            canAccept={canVerify}
          />
        </TabsContent>

        <TabsContent value="documents" className="mt-4">
          <DocumentsPanel
            projectId={projectId}
            docs={docs}
            canManage={canManage}
            activeDocIds={activeDocIds}
            startAi={startAi}
          />
        </TabsContent>
      </Tabs>

      <ExploreAppDialog
        projectId={projectId}
        environments={environments}
        signInCases={signInCases}
        open={exploreOpen}
        onOpenChange={setExploreOpen}
        startAi={startAi}
      />

      {canChat && (
        <RequirementsChat
          projectId={projectId}
          userId={po.currentUserId}
          projectName={projectName}
          tab={tab === "drafts" ? "drafts" : "requirements"}
          open={chatOpen}
          onOpenChange={setChatOpen}
          requirements={requirements}
          draftCount={drafts.length}
          docs={docs.map((doc) => ({ id: doc.id, title: doc.title }))}
          onFocusRequirement={focusFromChat}
          onConnect={(after) => {
            retryRef.current = after;
            setConnectOpen(true);
          }}
        />
      )}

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
