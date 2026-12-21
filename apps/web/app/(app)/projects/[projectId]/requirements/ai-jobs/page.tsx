import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { AiJobHistory } from "@/features/requirements/components/ai-job-history";
import { canManageTestCases } from "@/lib/permissions";
import { requireProjectAccess } from "@/lib/project-access";
import { requireUser } from "@/lib/session";
import { listJobHistory } from "@/services/ai-job.service";
import { getProject } from "@/services/project.service";
import { REQUIREMENT_JOB_KINDS } from "@/utils/ai-job";
import { aiJobHistoryQuerySchema } from "@wetestcase/dto";

export const metadata: Metadata = { title: "AI job history" };

export default async function AiJobHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { projectId } = await params;
  await requireProjectAccess(projectId, user);

  const project = await getProject(projectId).catch(() => null);
  if (!project) notFound();

  // A filter the link got wrong is left out, rather than refusing the page.
  const raw = Object.entries(await searchParams)
    .map(([key, value]) => [key, Array.isArray(value) ? value[0] : value] as const)
    .filter(([, value]) => value !== undefined && value !== "" && value !== "ALL");
  const query = aiJobHistoryQuerySchema.parse(
    Object.fromEntries(
      raw.filter(([key, value]) => aiJobHistoryQuerySchema.shape[key as keyof typeof aiJobHistoryQuerySchema.shape]?.safeParse(value).success),
    ),
  );
  const history = await listJobHistory(projectId, [...REQUIREMENT_JOB_KINDS], query);

  return (
    <div className="space-y-6">
      <Breadcrumbs
        items={[
          { label: "Projects", href: "/projects" },
          { label: project.name, href: `/projects/${projectId}` },
          { label: "Requirements", href: `/projects/${projectId}/requirements` },
          { label: "AI job history" },
        ]}
      />
      <PageHeader
        title="AI job history"
        description="Every AI job on the Requirements page, newest first: reading documents, drafting the IA and test cases, exploring the app. Dismissed and fixed ones are here too."
      />
      <AiJobHistory history={history} canManage={canManageTestCases(user.role)} />
    </div>
  );
}
