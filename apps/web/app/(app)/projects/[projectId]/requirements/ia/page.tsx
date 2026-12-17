import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { IaPage } from "@/features/ia/components/ia-page";
import { canManageTestCases } from "@/lib/permissions";
import { requireProjectAccess } from "@/lib/project-access";
import { requireUser } from "@/lib/session";
import { listJobs } from "@/services/ai-job.service";
import { getIa } from "@/services/ia.service";
import { getProject } from "@/services/project.service";
import { listRequirementDocs } from "@/services/requirement.service";

export const metadata: Metadata = { title: "IA" };

export default async function ProjectIaPage({ params }: { params: Promise<{ projectId: string }> }) {
  const user = await requireUser();
  const { projectId } = await params;
  await requireProjectAccess(projectId, user);

  const project = await getProject(projectId).catch(() => null);
  if (!project) notFound();

  const [ia, docs, jobs] = await Promise.all([
    getIa(projectId),
    listRequirementDocs(projectId),
    listJobs(projectId, { kinds: ["DRAFT_IA"] }),
  ]);
  const drafting = jobs.some((job) => job.status === "QUEUED" || job.status === "RUNNING");

  return (
    <div className="space-y-6">
      <Breadcrumbs
        items={[
          { label: "Projects", href: "/projects" },
          { label: project.name, href: `/projects/${projectId}` },
          { label: "Requirements", href: `/projects/${projectId}/requirements` },
          { label: "IA" },
        ]}
      />
      <PageHeader
        title="IA"
        description="The product's modules, features and sub-features, generated from the PRD and FRD under Requirements › Documents. Review and apply changes here; each feature and sub-feature becomes a requirement to draft test cases from."
      />
      <IaPage
        projectId={projectId}
        ia={ia}
        docs={docs}
        canManage={canManageTestCases(user.role)}
        drafting={drafting}
      />
    </div>
  );
}
