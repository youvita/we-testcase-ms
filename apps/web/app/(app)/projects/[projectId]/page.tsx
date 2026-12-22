import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Bot,
  BugPlay,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  ClipboardList,
  FileText,
  ListChecks,
  Server,
  XCircle,
} from "lucide-react";

import { ProjectTour } from "@/components/coach-marks/tours";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PageHeader } from "@/components/shared/page-header";
import { ProjectStatusBadge } from "@/components/shared/priority-badge";
import { StatCard } from "@/components/shared/stat-card";
import { DailyExecutionChart } from "@/features/dashboard/components/daily-execution-chart";
import { ModuleProgressList } from "@/features/dashboard/components/module-progress-list";
import { StatusDonut } from "@/features/dashboard/components/status-donut";
import { ModuleManager } from "@/features/modules/components/module-manager";
import { ExportMenu } from "@/features/reports/components/export-menu";
import { withBasePath } from "@/lib/base-path";
import { PLATFORM_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { canManageProjects } from "@/lib/permissions";
import {
  hasProjectAccess,
  requireProjectAccess,
} from "@/lib/project-access";
import { getSessionUser, requireUser } from "@/lib/session";
import { getProjectDashboard } from "@/services/dashboard.service";
import { listModules } from "@/services/module.service";
import { getProject } from "@/services/project.service";
import { listReportEnvironments } from "@/services/report.service";
import { formatDate } from "@/utils/format";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ projectId: string }>;
}): Promise<Metadata> {
  const { projectId } = await params;

  // Metadata renders before the page can redirect, so it gets the same access
  // check — otherwise the project's name would show in the tab of someone who
  // is about to be sent to /forbidden.
  const user = await getSessionUser();
  if (!(await hasProjectAccess(projectId, user))) return { title: "Project" };

  try {
    const project = await getProject(projectId);
    return { title: project.name };
  } catch {
    return { title: "Project" };
  }
}

export default async function ProjectOverviewPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const user = await requireUser();
  const { projectId } = await params;
  await requireProjectAccess(projectId, user);

  const project = await getProject(projectId).catch(() => null);
  if (!project) notFound();

  const [dashboard, modules, reportEnvironments] = await Promise.all([
    getProjectDashboard(projectId),
    listModules(projectId),
    listReportEnvironments(projectId),
  ]);

  const { stats } = dashboard;
  const problemCount = stats.failed + stats.blocked;

  return (
    <div className="space-y-6">
      {/* The first time in a project: what its pages are for. */}
      <ProjectTour userId={user.id} />
      <Breadcrumbs
        items={[
          { label: "Projects", href: "/projects" },
          { label: project.name },
        ]}
      />

      <PageHeader
        title={project.name}
        beside={
          // What the project is at a glance: its state, and which version.
          <>
            <ProjectStatusBadge status={project.status} />
            {project.version && (
              <span className="text-sm text-muted-foreground">
                <span aria-hidden className="mr-2.5 text-muted-foreground/50">·</span>
                v{project.version}
              </span>
            )}
          </>
        }
        description={project.description ?? undefined}
        actions={
          <span data-tour="project-export" className="inline-flex">
            <ExportMenu projectId={projectId} format="pdf" environments={reportEnvironments} />
          </span>
        }
      >
        <Details>
          {project.platforms.length > 0 && (
            <span>
              Platform{" "}
              <span className="text-foreground">
                {project.platforms.map((platform) => PLATFORM_LABELS[platform]).join(" · ")}
              </span>
            </span>
          )}
          <span>
            PO <span className="text-foreground">{project.productOwner?.name ?? "Unassigned"}</span>
          </span>
          {project.members.length > 0 && (
            <span>
              In charge{" "}
              <span className="text-foreground">
                {project.members.map((member) => member.name).join(", ")}
              </span>
            </span>
          )}
          {(project.startDate || project.endDate) && (
            <span>
              {formatDate(project.startDate)} – {formatDate(project.endDate)}
            </span>
          )}
        </Details>

        {/* The project's pages, as a tab bar under the details. Trash is on
            the Test cases page, beside the list it belongs to. */}
        <nav
          aria-label="Project pages"
          className="flex items-end gap-1 overflow-x-auto border-b"
        >
          {/* In the order the work goes, so a newcomer knows where to start
              and what comes next; each says what to do there on hover. */}
          <PageTab
            href={`/projects/${projectId}/requirements`}
            icon={FileText}
            tour="project-requirements"
            hint="Upload the PRD/FRD and let the AI draft test cases from it"
          >
            Requirements
          </PageTab>
          <PageTab
            href={`/projects/${projectId}/test-cases`}
            icon={ListChecks}
            tour="project-test-cases"
            hint="Review, write or import the cases, then run them and record results"
          >
            Test cases
            <TabCount>{stats.total}</TabCount>
          </PageTab>
          <PageTab
            href={`/projects/${projectId}/environments`}
            icon={Server}
            tour="project-environments"
            hint="Set up where the project is tested: its URLs and settings"
          >
            Environments
            <TabCount>{project.runEnvironments.length}</TabCount>
          </PageTab>
          <PageTab
            href={`/projects/${projectId}/automation`}
            icon={Bot}
            tour="project-automation"
            hint="Run cases automatically in a browser against an environment"
          >
            Automation
          </PageTab>
          <PageTab
            href={`/projects/${projectId}/failed`}
            icon={BugPlay}
            tour="project-failed"
            hint="Follow up what failed or is blocked, and retest once it's fixed"
          >
            Failed &amp; blocked
            {problemCount > 0 && <TabCount tone="problem">{problemCount}</TabCount>}
          </PageTab>
        </nav>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
        <StatCard
          label="Test cases"
          value={stats.total}
          icon={ClipboardList}
          hint={`${modules.length} module${modules.length === 1 ? "" : "s"}`}
        />
        <StatCard
          label="Passed"
          value={stats.passed}
          tone="passed"
          icon={CheckCircle2}
        />
        <StatCard
          label="Failed"
          value={stats.failed}
          tone="failed"
          icon={XCircle}
        />
        <StatCard
          label="Blocked"
          value={stats.blocked}
          tone="blocked"
          icon={CircleSlash}
        />
        <StatCard
          label="Not run"
          value={stats.notRun}
          tone="notrun"
          icon={CircleDashed}
        />
        <StatCard
          label="Execution"
          value={`${stats.executionRate}%`}
          hint={`Pass rate ${stats.passRate}%`}
        />
      </div>

      {/* Both cards are direct grid children so the grid's default stretch
          makes them share a row height — wrapping either one in a <div> would
          stretch the wrapper and leave the card itself short. */}
      <div className="grid gap-6 lg:grid-cols-3">
        <StatusDonut stats={stats} />
        <DailyExecutionChart
          data={dashboard.daily}
          className="lg:col-span-2"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <ModuleProgressList modules={dashboard.moduleProgress} />

        <ModuleManager
          projectId={projectId}
          modules={modules.map((mod) => ({
            id: mod.id,
            name: mod.name,
            description: mod.description,
            testCaseCount: mod._count.testCases,
          }))}
          canManage={canManageProjects(user.role)}
        />
      </div>

      {stats.total === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Get started</CardTitle>
            <CardDescription>
              This project has no test cases yet.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button asChild>
              <Link href={`/projects/${projectId}/test-cases`}>
                Import Excel test cases
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <a href={withBasePath(`/api/import-template?projectId=${projectId}`)}>
                Download a template
              </a>
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/** A line of project details, with a dot between each. */
function Details({ children }: { children: React.ReactNode }) {
  const items = (Array.isArray(children) ? children : [children]).flat().filter(Boolean);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-muted-foreground">
      {items.map((item, index) => (
        <span key={index} className="inline-flex items-center gap-2">
          {index > 0 && (
            <span aria-hidden className="text-muted-foreground/50">
              ·
            </span>
          )}
          {item}
        </span>
      ))}
    </div>
  );
}

function PageTab({
  href,
  icon: Icon,
  tour,
  hint,
  className,
  children,
}: {
  href: string;
  icon: LucideIcon;
  tour?: string;
  /** What to do on the page, on hover. */
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      data-tour={tour}
      title={hint}
      className={cn(
        "-mb-px inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-t-md border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground transition-colors",
        "hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <Icon className="size-4" aria-hidden />
      {children}
    </Link>
  );
}

function TabCount({ tone, children }: { tone?: "problem"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "rounded-full px-1.5 text-xs font-semibold tabular-nums",
        tone === "problem" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}
