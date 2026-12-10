"use client";

import { PaginationControls } from "@/components/shared/pagination-controls";
import { useClientPagination } from "@/hooks/use-client-pagination";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FolderKanban,
  LayoutGrid,
  List,
  ListOrdered,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ResetColumnsButton, useColumnLayout, type ColumnDef } from "@/components/shared/column-layout";
import { EmptyState } from "@/components/shared/empty-state";
import {
  PlatformBadge,
  ProjectStatusBadge,
} from "@/components/shared/priority-badge";
import {
  StatusMeter,
  StatusMeterLegend,
} from "@/components/shared/progress-meter";
import { SearchInput } from "@/components/shared/search-input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  SCROLL_BOX,
  STICKY_HEADER,
  TableRow,
} from "@/components/ui/table";
import { PROJECT_STATUSES, PROJECT_STATUS_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { api, errorMessage } from "@/utils/api-client";
import { formatDate } from "@/utils/format";
import type { Project, ProjectWithStats } from "@/types";
import { useScenarioRun } from "@/features/automation/components/scenarios-card";

import {
  ProjectFormDialog,
  type MemberOption,
  type ProductOwnerOption,
} from "./project-form-dialog";

type ProjectView = "card" | "list";

/**
 * Project grid with search and status filtering.
 *
 * Filtering happens client-side: the project list is small (tens of rows, not
 * thousands) and already fully loaded by the server component, so a round trip
 * per keystroke would be wasted work.
 */
type ProjectColumn = "project" | "progress" | "po" | "modules" | "timeline";

/** The list's columns; the last three show only on wider screens, as before. */
const PROJECT_COLUMNS: ColumnDef<ProjectColumn>[] = [
  { key: "project", label: "Project", fill: true },
  { key: "progress", label: "Progress", width: 240 },
  { key: "po", label: "Product owner (PO)", width: 180, from: "md" },
  { key: "modules", label: "Modules", width: 100, from: "lg" },
  { key: "timeline", label: "Timeline", width: 200, from: "xl" },
];

/** Shows a column only from its breakpoint up, as the list always has. */
const FROM_CLASS: Record<ProjectColumn, string | undefined> = {
  project: undefined,
  progress: undefined,
  po: "hidden md:table-cell",
  modules: "hidden lg:table-cell text-right",
  timeline: "hidden xl:table-cell",
};

export function ProjectList({
  projects,
  productOwners,
  memberCandidates,
  canManage,
  canDelete,
  startCreating = false,
}: {
  projects: ProjectWithStats[];
  productOwners: ProductOwnerOption[];
  memberCandidates: MemberOption[];
  canManage: boolean;
  canDelete: boolean;
  /** Open the New project form straight away (`/projects?new=1`). */
  startCreating?: boolean;
}) {
  const router = useRouter();
  const scenarioRun = useScenarioRun();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [view, setView] = useState<ProjectView>("card");
  const [formOpen, setFormOpen] = useState(startCreating);
  const [editing, setEditing] = useState<ProjectWithStats | undefined>();
  const [deleting, setDeleting] = useState<ProjectWithStats | null>(null);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();

    return projects.filter((project) => {
      if (statusFilter !== "ALL" && project.status !== statusFilter) {
        return false;
      }
      if (!term) return true;

      return (
        project.name.toLowerCase().includes(term) ||
        (project.description ?? "").toLowerCase().includes(term) ||
        (project.version ?? "").toLowerCase().includes(term)
      );
    });
  }, [projects, search, statusFilter]);
  const paging = useClientPagination(filtered, `${search}|${statusFilter}`);
  const layout = useColumnLayout("wtc:projects-layout", PROJECT_COLUMNS, {
    trailing: canManage ? 48 : undefined,
  });

  async function handleDelete() {
    if (!deleting) return;
    try {
      await api.delete(`/api/projects/${deleting.id}`);
      toast.success(`Deleted "${deleting.name}"`);
      setDeleting(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error; // keeps the confirm dialog open
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        {/* Search and status together: what "Find a project" points at. */}
        <div data-tour="projects-find" className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search projects…"
          tooltip="Matches the project name, description and version."
          className="w-full sm:w-72"
        />

        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="sm:w-[170px]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All statuses</SelectItem>
            {PROJECT_STATUSES.map((status) => (
              <SelectItem key={status} value={status}>
                {PROJECT_STATUS_LABELS[status]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        </div>

        <div className="flex-1" />

        {view === "list" && <ResetColumnsButton layout={layout} />}

        <span data-tour="projects-view" className="inline-flex">
          <ViewToggle value={view} onChange={setView} />
        </span>

        {canManage && (
          <Button
            data-tour="projects-new"
            onClick={() => {
              setEditing(undefined);
              setFormOpen(true);
            }}
          >
            <Plus className="mr-2 size-4" />
            New project
          </Button>
        )}
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={FolderKanban}
          title={
            projects.length === 0 ? "No projects yet" : "No matching projects"
          }
          description={
            projects.length === 0
              ? canManage
                ? "Create a project, add its modules, then import your Excel test cases."
                : "No projects have been shared with you yet."
              : "Try a different search term or clear the status filter."
          }
          action={
            projects.length === 0 && canManage ? (
              <Button
                onClick={() => {
                  setEditing(undefined);
                  setFormOpen(true);
                }}
              >
                <Plus className="mr-2 size-4" />
                New project
              </Button>
            ) : undefined
          }
        />
      ) : view === "card" ? (
        <div data-tour="projects-list" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {paging.pageItems.map((project) => (
            <Card
              key={project.id}
              className="group relative flex flex-col transition-colors hover:border-primary/50 hover:bg-muted/30"
            >
              <CardContent className="flex flex-1 flex-col gap-4 p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    {/*
                      Stretched link: the ::after overlay makes the whole card
                      the hit area while keeping a single anchor per card, so
                      the accessible name stays the project name. `truncate`
                      sits on the inner span — its `overflow: hidden` would
                      clip the overlay if it were on the anchor itself.
                    */}
                    <Link
                      href={`/projects/${project.id}`}
                      className="block font-semibold after:absolute after:inset-0 after:content-['']"
                    >
                      <span className="block truncate">{project.name}</span>
                    </Link>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <ProjectStatusBadge status={project.status} />
                      {project.version && <span>v{project.version}</span>}
                      <ProjectEnvironment project={project} />
                      {project.platforms.map((platform) => (
                        <PlatformBadge key={platform} platform={platform} />
                      ))}
                    </div>
                  </div>

                  {canManage && (
                    <ProjectActions
                      project={project}
                      canDelete={canDelete}
                      onEdit={() => {
                        setEditing(project);
                        setFormOpen(true);
                      }}
                      onDelete={() => setDeleting(project)}
                      onRunScenario={(scenario) => void scenarioRun.run(project.id, scenario)}
                    />
                  )}
                </div>

                {project.description && (
                  <p className="line-clamp-2 text-sm text-muted-foreground">
                    {project.description}
                  </p>
                )}

                <div className="mt-auto space-y-2">
                  <div className="flex items-baseline justify-between text-sm">
                    <span className="text-muted-foreground">
                      {project.stats.executed} of {project.stats.total} executed
                    </span>
                    <span className="font-semibold tabular-nums">
                      {project.stats.executionRate}%
                    </span>
                  </div>
                  <StatusMeter stats={project.stats} />
                  <StatusMeterLegend stats={project.stats} />
                </div>

                <div className="flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                  <span className="truncate">
                    PO: {project.productOwner?.name ?? "Unassigned"}
                  </span>
                  <span className="shrink-0">
                    {project.moduleCount} module
                    {project.moduleCount === 1 ? "" : "s"}
                  </span>
                </div>

                {(project.startDate || project.endDate) && (
                  <p className="text-xs text-muted-foreground">
                    {formatDate(project.startDate)} – {formatDate(project.endDate)}
                  </p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <Card data-tour="projects-list" className="overflow-hidden">
          <Table containerClassName={SCROLL_BOX} {...layout.tableProps}>
            {layout.colgroup}
            <TableHeader className={cn(STICKY_HEADER, "bg-card")}>
              <TableRow className={layout.headRowClassName}>
                {layout.order.map((column) =>
                  layout.head(
                    column,
                    <span className="block truncate">
                      {PROJECT_COLUMNS.find((c) => c.key === column)!.label}
                    </span>,
                    FROM_CLASS[column],
                  ),
                )}
                {canManage && <TableHead />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.pageItems.map((project) => (
                // Whole-row hit area, like the cards have. A stretched link
                // can't do it here: `position: relative` on a <tr> is not a
                // reliable containing block, so the overlay escapes the row
                // and covers the table. The name link stays a real anchor for
                // keyboard and middle-click.
                <TableRow
                  key={project.id}
                  className="cursor-pointer"
                  onClick={() => router.push(`/projects/${project.id}`)}
                >
                  {layout.order.map((column) => (
                    <TableCell key={column} {...layout.cell(column, FROM_CLASS[column])}>
                      <ProjectCell column={column} project={project} />
                    </TableCell>
                  ))}

                  {canManage && (
                    <TableCell
                      className="text-right"
                      // Keep menu clicks from triggering the row navigation.
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ProjectActions
                        project={project}
                        canDelete={canDelete}
                        onEdit={() => {
                          setEditing(project);
                          setFormOpen(true);
                        }}
                        onDelete={() => setDeleting(project)}
                        onRunScenario={(scenario) => void scenarioRun.run(project.id, scenario)}
                      />
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {filtered.length > 0 && (
        <PaginationControls
          page={paging.page}
          pageSize={paging.pageSize}
          total={paging.total}
          totalPages={paging.totalPages}
          onPageChange={paging.setPage}
          onPageSizeChange={paging.setPageSize}
        />
      )}

      {canManage && (
        <ProjectFormDialog
          open={formOpen}
          onOpenChange={(next) => {
            setFormOpen(next);
            // Drop `?new=1`, so a refresh does not open the form again.
            if (!next && startCreating) router.replace("/projects", { scroll: false });
          }}
          project={editing}
          productOwners={productOwners}
          memberCandidates={memberCandidates}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`Delete "${deleting?.name}"?`}
        description={
          <>
            This permanently deletes{" "}
            <strong>{deleting?.stats.total ?? 0} test cases</strong>, every
            module, and all recorded execution history and attachments for this
            project. This cannot be undone.
          </>
        }
        confirmLabel="Delete project"
        onConfirm={handleDelete}
      />
      {scenarioRun.dialog}
    </div>
  );
}

/** Segmented card/list switch. Cards are the default view. */
function ViewToggle({
  value,
  onChange,
}: {
  value: ProjectView;
  onChange: (next: ProjectView) => void;
}) {
  const options = [
    { view: "card" as const, icon: LayoutGrid, label: "Card view" },
    { view: "list" as const, icon: List, label: "List view" },
  ];

  return (
    <div className="flex items-center gap-1 rounded-md border bg-background p-0.5">
      {options.map(({ view, icon: Icon, label }) => (
        <Button
          key={view}
          type="button"
          variant="ghost"
          size="icon"
          // aria-pressed rather than a radiogroup: this only changes how the
          // same data is rendered, so it reads as a toggle, not a choice.
          aria-pressed={value === view}
          aria-label={label}
          title={label}
          className={cn(
            "size-8",
            value === view && "bg-accent text-accent-foreground shadow-sm",
          )}
          onClick={() => onChange(view)}
        >
          <Icon className="size-4" />
        </Button>
      ))}
    </div>
  );
}

/** Run-a-scenario, edit and delete menu, shared by both views. */
function ProjectActions({
  project,
  canDelete,
  onEdit,
  onDelete,
  onRunScenario,
}: {
  project: ProjectWithStats;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
  /** Against the project's default environment. */
  onRunScenario: (scenario: { id: string; name: string }) => void;
}) {
  // Only those with a case to run.
  const runnable = project.scenarios.filter((s) => s.caseCount > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          // z-10 keeps this above the card's stretched link overlay, otherwise
          // opening the menu would navigate instead.
          className="relative z-10 size-8 shrink-0"
          aria-label={`Actions for ${project.name}`}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {runnable.length === 1 ? (
          <DropdownMenuItem onSelect={() => onRunScenario(runnable[0]!)}>
            <Play className="mr-2 size-4" />
            Run {runnable[0]!.name}
            <span className="ml-auto pl-3 text-xs text-muted-foreground">{runnable[0]!.caseCount}</span>
          </DropdownMenuItem>
        ) : runnable.length > 1 ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Play className="mr-2 size-4" />
              Run scenario
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {runnable.map((scenario) => (
                <DropdownMenuItem key={scenario.id} onSelect={() => onRunScenario(scenario)}>
                  {scenario.name}
                  <span className="ml-auto pl-3 text-xs text-muted-foreground">{scenario.caseCount}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : (
          // Says where to set one up, rather than hiding the option.
          <DropdownMenuItem asChild>
            <Link href={`/projects/${project.id}/automation`} className="text-muted-foreground">
              <ListOrdered className="mr-2 size-4" />
              Set up scenarios
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={onEdit}>
          <Pencil className="mr-2 size-4" />
          Edit
        </DropdownMenuItem>
        {canDelete && (
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={onDelete}
          >
            <Trash2 className="mr-2 size-4" />
            Delete
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Where the project runs by default; an old label until one is chosen. */
function ProjectEnvironment({ project }: { project: ProjectWithStats }) {
  const name = project.defaultEnvironment?.name ?? project.environment;
  return name ? <span title="Default run environment">{name}</span> : null;
}

/** What one column of the project list shows for a project. */
function ProjectCell({ column, project }: { column: ProjectColumn; project: ProjectWithStats }) {
  switch (column) {
    case "project":
      return (
        <div className="min-w-0 space-y-1">
          <Link href={`/projects/${project.id}`} className="block truncate font-medium">
            {project.name}
          </Link>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <ProjectStatusBadge status={project.status} />
            {project.version && <span>v{project.version}</span>}
            <ProjectEnvironment project={project} />
            {project.platforms.map((platform) => (
              <PlatformBadge key={platform} platform={platform} />
            ))}
          </div>
        </div>
      );
    case "progress":
      return (
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              {project.stats.executed} of {project.stats.total} executed
            </span>
            <span className="font-semibold tabular-nums">{project.stats.executionRate}%</span>
          </div>
          <StatusMeter stats={project.stats} />
        </div>
      );
    case "po":
      return <span className="text-sm text-muted-foreground">{project.productOwner?.name ?? "Unassigned"}</span>;
    case "modules":
      return <span className="text-sm tabular-nums text-muted-foreground">{project.moduleCount}</span>;
    case "timeline":
      return (
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {project.startDate || project.endDate
            ? `${formatDate(project.startDate)} – ${formatDate(project.endDate)}`
            : "—"}
        </span>
      );
  }
}
