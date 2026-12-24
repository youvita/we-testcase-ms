import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  CircleHelp,
  FileCheck2,
  FileText,
  FileWarning,
  Sparkles,
} from "lucide-react";

import { PageTour } from "@/components/coach-marks/tours";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { StatCard } from "@/components/shared/stat-card";
import { RequirementsWorkspace } from "@/features/requirements/components/requirements-workspace";
import { canAnswerPo, canAskPo, canManageTestCases, canVerifyRequirements } from "@/lib/permissions";
import { requireProjectAccess } from "@/lib/project-access";
import { requireUser } from "@/lib/session";
import { listJobs } from "@/services/ai-job.service";
import { listPoQuestions } from "@/services/clarification.service";
import { listProjectPos } from "@/services/product-owner.service";
import { listMentionable } from "@/services/mention.service";
import { listModules } from "@/services/module.service";
import { listSignInCases } from "@/services/automation-script.service";
import { listRunEnvironments } from "@/services/run-environment.service";
import { getProject } from "@/services/project.service";
import {
  listRequirementDocs,
  listRequirements,
} from "@/services/requirement.service";
import { listPendingDrafts } from "@/services/test-case-draft.service";
import { getIa } from "@/services/ia.service";
import { REQUIREMENT_JOB_KINDS } from "@/utils/ai-job";

export const metadata: Metadata = { title: "Requirements" };

export default async function RequirementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ explore?: string; generate?: string; tab?: string; focus?: string; coverage?: string }>;
}) {
  const user = await requireUser();
  const { projectId } = await params;
  await requireProjectAccess(projectId, user);

  const project = await getProject(projectId).catch(() => null);
  if (!project) notFound();

  const [docs, requirements, ia, drafts, jobs, environments, signInCases, questions, pos, people, modules, { explore, generate, tab, focus, coverage: coverageParam }] =
    await Promise.all([
      listRequirementDocs(projectId),
      listRequirements(projectId),
      getIa(projectId),
      listPendingDrafts(projectId),
      listJobs(projectId, { kinds: [...REQUIREMENT_JOB_KINDS] }),
      listRunEnvironments(projectId),
      listSignInCases(projectId),
      listPoQuestions(projectId),
      listProjectPos(projectId, user.id),
      listMentionable(projectId),
      listModules(projectId),
      searchParams,
    ]);

  // Requirements confirmed gone from their document no longer count.
  const inForce = requirements.filter((req) => req.status === "ACTIVE");
  const covered = inForce.filter((req) => req.testCases.length > 0).length;
  const withQuestions = inForce.filter((req) => req.openQuestions).length;
  const unverified = inForce.filter((req) => !req.verifiedAt).length;
  const coverage = inForce.length
    ? Math.round((covered / inForce.length) * 100)
    : 0;

  return (
    <div className="space-y-6">
      <PageTour page="requirements" userId={user.id} />
      <Breadcrumbs
        items={[
          { label: "Projects", href: "/projects" },
          { label: project.name, href: `/projects/${projectId}` },
          { label: "Requirements" },
        ]}
      />

      <PageHeader
        title="Requirements"
        description="Upload the PRD or FRD, let the AI read it into requirements, then draft and review test cases that trace back to them."
      />

      <div data-tour="req-stats" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Requirements"
          value={inForce.length}
          icon={FileText}
          hint={`${docs.length} document${docs.length === 1 ? "" : "s"}${unverified > 0 ? ` · ${unverified} not verified by the PO` : ""}`}
        />
        <StatCard
          label="Covered by tests"
          value={`${coverage}%`}
          tone="passed"
          icon={FileCheck2}
          hint={`${covered} of ${inForce.length}`}
        />
        <StatCard
          label="Not covered"
          value={inForce.length - covered}
          tone={inForce.length - covered > 0 ? "failed" : undefined}
          icon={FileWarning}
        />
        <StatCard
          label="Open questions"
          value={withQuestions}
          tone={withQuestions > 0 ? "blocked" : undefined}
          icon={CircleHelp}
          hint={drafts.length > 0 ? `${drafts.length} drafts to review` : undefined}
        />
      </div>

      <RequirementsWorkspace
        projectId={projectId}
        projectVersion={project.version}
        docs={docs}
        requirements={requirements}
        ia={ia}
        drafts={drafts}
        jobs={jobs}
        platforms={project.platforms}
        canManage={canManageTestCases(user.role)}
        canVerify={canVerifyRequirements(user.role)}
        environments={environments}
        signInCases={signInCases}
        // Not once an IA is applied: explored cases would follow no IA item.
        openExplore={explore === "1" && !ia.current && canManageTestCases(user.role)}
        openGenerate={generate === "ia" && canManageTestCases(user.role)}
        questions={questions}
        po={{
          pos,
          currentUserId: user.id,
          canAsk: canAskPo(user.role),
          canAnswer: canAnswerPo(user.role),
        }}
        // From a notification: open the tab, and the requirement or draft on it.
        focus={(tab === "requirements" || tab === "drafts") && focus ? { tab, id: focus } : undefined}
        // From a reminder to verify: the requirements still waiting.
        showUnverified={coverageParam === "unverified"}
        people={people}
        moduleNames={modules.map((mod) => mod.name)}
        hasTestCases={modules.some((mod) => mod._count.testCases > 0)}
      />

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Sparkles className="size-3.5" />
        AI runs on the Claude subscription of whoever starts it. Nothing it
        writes becomes a test case until someone accepts it.
      </p>
    </div>
  );
}
