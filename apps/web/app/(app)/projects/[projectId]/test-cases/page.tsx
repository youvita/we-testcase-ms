import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { PageTour } from "@/components/coach-marks/tours";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { ScriptJobsPanel } from "@/features/automation/components/script-jobs-panel";
import { ExportMenu } from "@/features/reports/components/export-menu";
import { TestCaseFilters } from "@/features/test-cases/components/test-case-filters";
import { TestCaseTable } from "@/features/test-cases/components/test-case-table";
import { TestCaseToolbar } from "@/features/test-cases/components/test-case-toolbar";
import { LIST_QUERY_COOKIE } from "@/features/test-cases/list-query";
import { canManageTestCases } from "@/lib/permissions";
import { requireProjectAccess } from "@/lib/project-access";
import { requireUser } from "@/lib/session";
import { testCaseQuerySchema } from "@/lib/validations";
import { listModules } from "@/services/module.service";
import { getProject } from "@/services/project.service";
import { listSubModules, listTestCases } from "@/services/test-case.service";
import { listScriptJobs } from "@/services/ai-scripts.service";
import { listSignInCases } from "@/services/automation-script.service";
import { listRunEnvironments } from "@/services/run-environment.service";

export const metadata: Metadata = { title: "Test Cases" };

export default async function TestCasesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { projectId } = await params;
  await requireProjectAccess(projectId, user);
  const rawSearchParams = await searchParams;

  // Back to the bare list: reopen it with the filters last used here.
  if (Object.keys(rawSearchParams).length === 0) {
    const remembered = (await cookies()).get(LIST_QUERY_COOKIE)?.value;
    if (remembered) redirect(`/projects/${projectId}/test-cases?${remembered}`);
  }

  // Drop blank and "ALL" sentinels so the schema's defaults apply.
  const normalized = Object.fromEntries(
    Object.entries(rawSearchParams)
      .map(([key, value]) => [key, Array.isArray(value) ? value[0] : value])
      .filter(([, value]) => value !== undefined && value !== "" && value !== "ALL"),
  );

  const query = testCaseQuerySchema.parse(normalized);

  const canManage = canManageTestCases(user.role);
  const [project, modules, subModules, page, environments, scriptJobs, signInCases] = await Promise.all([
    getProject(projectId),
    listModules(projectId),
    listSubModules(projectId),
    listTestCases(projectId, query),
    canManage ? listRunEnvironments(projectId) : Promise.resolve([]),
    canManage ? listScriptJobs(projectId) : Promise.resolve([]),
    canManage ? listSignInCases(projectId) : Promise.resolve([]),
  ]);

  return (
    <div className="space-y-6">
      <PageTour page="test-cases" userId={user.id} />
      <Breadcrumbs
        items={[
          { label: "Projects", href: "/projects" },
          { label: project.name, href: `/projects/${projectId}` },
          { label: "Test Cases" },
        ]}
      />

      <PageHeader
        title="Test Cases"
        description={`${page.total} test case${page.total === 1 ? "" : "s"} in ${project.name}`}
        actions={
          <>
            {/* Those who can import get one Excel menu from the toolbar. */}
            {!canManage && (
              <span data-tour="cases-excel" className="inline-flex">
                <ExportMenu
                  projectId={projectId}
                  excelScope="cases"
                  withListFilters
                />
              </span>
            )}
            {canManage && (
              <TestCaseToolbar
                projectId={projectId}
                modules={modules.map((m) => ({ id: m.id, name: m.name }))}
                subModules={subModules}
                platforms={project.platforms}
              />
            )}
          </>
        }
      />

      <TestCaseFilters
        modules={modules.map((m) => ({ id: m.id, name: m.name }))}
        subModules={subModules}
        platforms={project.platforms}
        viewerId={user.id}
      />

      {canManage && <ScriptJobsPanel projectId={projectId} initialRows={scriptJobs} />}

      <TestCaseTable
        projectId={projectId}
        environments={environments}
        signInCases={signInCases}
        page={page}
        modules={modules.map((m) => ({ id: m.id, name: m.name }))}
        subModules={subModules}
        platforms={project.platforms}
        canManage={canManage}
      />
    </div>
  );
}
