import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Trash2 } from "lucide-react";

import { PageTour } from "@/components/coach-marks/tours";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { ScriptJobsPanel } from "@/features/automation/components/script-jobs-panel";
import { ExportMenu } from "@/features/reports/components/export-menu";
import { TestCaseFilters } from "@/features/test-cases/components/test-case-filters";
import { TestCaseTable } from "@/features/test-cases/components/test-case-table";
import { TestCaseToolbar } from "@/features/test-cases/components/test-case-toolbar";
import { FolderPanel } from "@/features/test-cases/components/folder-panel";
import { LIST_QUERY_COOKIE } from "@/features/test-cases/list-query";
import { canManageTestCases } from "@/lib/permissions";
import { requireProjectAccess } from "@/lib/project-access";
import { requireUser } from "@/lib/session";
import { testCaseQuerySchema } from "@/lib/validations";
import { getCaseTree } from "@/services/case-organize.service";
import { currentIaItems } from "@/services/ia.service";
import { listModules, moduleMainPlatforms } from "@/services/module.service";
import { getProject } from "@/services/project.service";
import { countTrash, listSubModules, listTestCases } from "@/services/test-case.service";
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
  const [project, modules, subModules, page, environments, scriptJobs, signInCases, tree, ia, trashed, modulePlatforms] = await Promise.all([
    getProject(projectId),
    listModules(projectId),
    listSubModules(projectId),
    listTestCases(projectId, query),
    canManage ? listRunEnvironments(projectId) : Promise.resolve([]),
    canManage ? listScriptJobs(projectId) : Promise.resolve([]),
    canManage ? listSignInCases(projectId) : Promise.resolve([]),
    getCaseTree(projectId),
    canManage ? currentIaItems(projectId) : Promise.resolve([]),
    countTrash(projectId),
    moduleMainPlatforms(projectId),
  ]);
  const treeTotal = { total: 0, NOT_RUN: 0, PASSED: 0, FAILED: 0, BLOCKED: 0 };
  for (const mod of tree.modules) {
    for (const key of Object.keys(treeTotal) as (keyof typeof treeTotal)[]) treeTotal[key] += mod[key];
  }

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
            {/* Deleted cases, beside the list they came from. */}
            <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
              <Link href={`/projects/${projectId}/test-cases/trash`}>
                <Trash2 className="mr-1.5 size-4" />
                Trash
                {trashed > 0 && (
                  <span className="ml-1.5 rounded-full bg-muted px-1.5 text-xs font-semibold tabular-nums">
                    {trashed}
                  </span>
                )}
              </Link>
            </Button>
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
                hasIa={ia.length > 0}
              />
            )}
          </>
        }
      />

      {/* Docked beside the app's menu rail, outside the page column. */}
      <FolderPanel
        projectId={projectId}
        tree={tree}
        total={treeTotal}
        canManage={canManage}
        canOrganize={ia.length > 0}
      />

      <TestCaseFilters
        modules={modules.map((m) => ({ id: m.id, name: m.name }))}
        subModules={subModules}
        platforms={project.platforms}
        modulePlatforms={modulePlatforms}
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
