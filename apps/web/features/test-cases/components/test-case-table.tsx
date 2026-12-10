"use client";

import {
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChevronsUpDown,
  ClipboardCopy,
  ClipboardList,
  Copy,
  Download,
  Eye,
  FolderTree,
  MoreHorizontal,
  Pencil,
  Play,
  Settings2,
  Sparkles,
  Trash2,
  TriangleAlert,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import type { FixStatus } from "@prisma/client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { PaginationControls } from "@/components/shared/pagination-controls";
import {
  PlatformBadge,
  PriorityBadge,
  TestTypeBadge,
} from "@/components/shared/priority-badge";
import { StatusBadge } from "@/components/shared/status-badge";
import { FIX_STATUS_SHORT_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { useQueryParams } from "@/hooks/use-query-params";
import { LIST_QUERY_COOKIE } from "@/features/test-cases/list-query";
import {
  OPTIONAL_COLUMNS,
  clampWidth,
  useColumnSettings,
  type MovableColumn,
  type SizableColumn,
} from "@/features/test-cases/column-settings";
import { api, errorMessage } from "@/utils/api-client";
import { formatRelative } from "@/utils/format";
import { LocalTime } from "@/components/shared/local-time";
import { copyBugReportFor } from "@/utils/copy-bug-report";
import type { Paginated, Platform, SubModuleOption, TestCaseListItem } from "@/types";
import { BulkWriteDialog } from "@/features/automation/components/bulk-write-dialog";
import { NewRunDialog } from "@/features/automation/components/new-run-dialog";
import {
  downloadCaseScript,
  downloadProjectScripts,
} from "@/features/automation/download-scripts";
import type { RunEnvironmentDto } from "@wetestcase/dto";

import {
  TestCaseFormDialog,
  type ModuleOption,
} from "./test-case-form-dialog";
import { CopyToProjectDialog } from "./copy-to-project-dialog";
import { SubModuleDialog } from "./sub-module-dialog";
import { TestCaseQuickView } from "./test-case-quick-view";

type SortKey = "tcId" | "testType" | "priority" | "module" | "updatedAt";

/** Matches the timeline while keeping closing decisions visible but neutral. */
const FIX_STATUS_TEXT: Record<Exclude<FixStatus, "NONE">, string> = {
  INVESTIGATING: "text-status-blocked",
  FIXED: "text-primary",
  RETESTING: "text-blue-600 dark:text-blue-400",
  WONT_FIX: "text-muted-foreground",
  NOT_A_BUG: "text-muted-foreground",
};

const HEADERS: Record<SizableColumn, { label: string; sort?: SortKey }> = {
  tcId: { label: "TC ID", sort: "tcId" },
  module: { label: "Module", sort: "module" },
  title: { label: "Test Case" },
  testType: { label: "Test Type", sort: "testType" },
  priority: { label: "Priority", sort: "priority" },
  platform: { label: "Platform" },
  status: { label: "Status" },
  updatedAt: { label: "Last Updated", sort: "updatedAt" },
  createdBy: { label: "Created By" },
  createdAt: { label: "Created Date" },
};

/** Widths of the columns that are not sized by hand. */
const CHECKBOX_WIDTH = 48;
const ACTIONS_WIDTH = 52;
/** Test Case never gets narrower than this while it fills the leftover room. */
const TITLE_MIN_WIDTH = 160;

type DropAt = { column: MovableColumn; side: "before" | "after" };

/**
 * Which rows are ticked, tagged with the row set they were ticked in.
 *
 * Selection is deliberately scoped to the rows on screen. Paging, filtering or
 * re-sorting yields a different row set, and "12 selected" would be a lie if
 * some of those rows were no longer visible — worse, "Delete selected" would
 * then destroy records the user cannot see.
 */
type Selection = { signature: string; ids: Set<string> };

/** Stable identity so the derived empty case does not re-render consumers. */
const NO_IDS: ReadonlySet<string> = new Set<string>();

export function TestCaseTable({
  projectId,
  page,
  modules,
  subModules = [],
  platforms,
  environments = [],
  signInCases = [],
  canManage,
}: {
  projectId: string;
  page: Paginated<TestCaseListItem>;
  modules: ModuleOption[];
  subModules?: SubModuleOption[];
  platforms: Platform[];
  /** For "Write scripts with Claude" on the selected cases. */
  environments?: RunEnvironmentDto[];
  signInCases?: { id: string; tcId: string; title: string }[];
  canManage: boolean;
}) {
  const router = useRouter();
  const columns = useColumnSettings();
  const [bulkWriteOpen, setBulkWriteOpen] = useState(false);
  const [bulkRunOpen, setBulkRunOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const { get, setParams, isPending } = useQueryParams({ rememberAs: LIST_QUERY_COOKIE });
  const [editing, setEditing] = useState<TestCaseListItem | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [deleting, setDeleting] = useState<TestCaseListItem | null>(null);
  const [quickViewId, setQuickViewId] = useState<string | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [subModuleOpen, setSubModuleOpen] = useState(false);

  const sort = (get("sort", "tcId") || "tcId") as SortKey;
  const order = get("order", "asc") === "desc" ? "desc" : "asc";

  // Comparing the row signature while rendering — rather than clearing the
  // selection from an effect — means the checkboxes never paint one stale frame
  // showing rows from the previous page as ticked.
  const signature = page.items.map((item) => item.id).join(",");
  const [selection, setSelection] = useState<Selection>({
    signature,
    ids: new Set(),
  });
  const selectedIds =
    selection.signature === signature ? selection.ids : NO_IDS;

  const selectedCases = page.items.filter((item) => selectedIds.has(item.id));
  const allSelected =
    page.items.length > 0 && selectedCases.length === page.items.length;

  function setSelected(ids: Set<string>) {
    setSelection({ signature, ids });
  }

  function toggleRow(id: string, checked: boolean) {
    const next = new Set(selectedIds);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
  }

  async function handleBulkDelete() {
    const ids = selectedCases.map((item) => item.id);
    if (ids.length === 0) return;

    try {
      const result = await api.delete<{ deleted: number; missing: number }>(
        `/api/projects/${projectId}/test-cases`,
        { ids },
      );

      toast.success(
        `Moved ${result.deleted} test case${result.deleted === 1 ? "" : "s"} to the Trash`,
        {
          ...(result.missing > 0
            ? { description: `${result.missing} were already gone — the list was out of date.` }
            : {}),
          action: { label: "Undo", onClick: () => void restore(ids) },
        },
      );

      setSelected(new Set());
      setBulkDeleteOpen(false);

      // Clearing the last page of results would otherwise strand the user on an
      // empty page, so step back instead of just refreshing in place.
      if (ids.length === page.items.length && page.page > 1) {
        setParams({ page: page.page - 1 });
      } else {
        router.refresh();
      }
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  }

  function toggleSort(key: SortKey) {
    // Same column flips direction; a new column starts ascending.
    setParams({
      sort: key,
      order: sort === key && order === "asc" ? "desc" : "asc",
    });
  }

  function SortIcon({ column }: { column: SortKey }) {
    if (sort !== column) {
      return <ChevronsUpDown className="ml-1.5 size-3.5 opacity-40" />;
    }
    return order === "asc" ? (
      <ArrowUp className="ml-1.5 size-3.5" />
    ) : (
      <ArrowDown className="ml-1.5 size-3.5" />
    );
  }

  // ── Column layout: order, widths, dragging ──────────────────────────────

  const tableRef = useRef<HTMLTableElement>(null);
  /** Set while a column edge is dragged, so the header does not start moving too. */
  const resizingRef = useRef(false);
  /** The width of the column being resized, shown live and saved on release. */
  const [liveWidth, setLiveWidth] = useState<{ column: SizableColumn; width: number } | null>(null);
  const [dragging, setDragging] = useState<MovableColumn | null>(null);
  const [dropAt, setDropAt] = useState<DropAt | null>(null);

  const widthOf = (column: SizableColumn) =>
    liveWidth?.column === column ? liveWidth.width : columns.widthOf(column);

  const shownColumns = columns.order.filter(
    (column) => column === "title" || columns.isShown(column),
  );
  const dataColumns: SizableColumn[] = ["tcId", ...shownColumns];

  // One column takes up the room the others leave: Test Case, until someone
  // sizes it, then the actions column at the far right. The table is never
  // narrower than its box, and scrolls sideways once the columns are wider.
  const titleWidth = widthOf("title");
  const sizedTotal =
    (canManage ? CHECKBOX_WIDTH : 0) +
    dataColumns.reduce((sum, column) => sum + (widthOf(column) ?? 0), 0) +
    (titleWidth === undefined ? ACTIONS_WIDTH : 0);
  const tableWidth = `max(100%, ${sizedTotal + (titleWidth === undefined ? TITLE_MIN_WIDTH : ACTIONS_WIDTH)}px)`;
  // Before anyone sizes a column the browser lays the table out, squeezing it
  // to fit the screen as it always has; the widths are only hints then.
  const fixedLayout = columns.sized || liveWidth !== null;

  /**
   * The first time a column is sized, the others keep the widths they have on
   * screen, so nothing jumps when the table switches to set widths. Test Case
   * still takes the leftover room.
   */
  function keepWidthsOnScreen() {
    if (columns.sized || !tableRef.current) return;
    const widths: Partial<Record<SizableColumn, number>> = {};
    for (const th of tableRef.current.querySelectorAll<HTMLElement>("thead th[data-col]")) {
      const column = th.dataset.col as SizableColumn;
      if (column !== "title") widths[column] = th.getBoundingClientRect().width;
    }
    columns.setWidths(widths);
  }

  function startResize(column: SizableColumn, event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = handle.closest("th")?.getBoundingClientRect().width ?? 0;
    let width: number | null = null;

    keepWidthsOnScreen();
    resizingRef.current = true;
    handle.setPointerCapture(event.pointerId);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (move: PointerEvent) => {
      width = clampWidth(column, startWidth + move.clientX - startX);
      setLiveWidth({ column, width });
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      resizingRef.current = false;
      if (width !== null) columns.setWidths({ [column]: width });
      setLiveWidth(null);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  }

  /** Double-clicking a column's edge: as wide as its widest cell on one line, as Excel does. */
  function autoFit(column: SizableColumn) {
    const table = tableRef.current;
    const box = table?.parentElement;
    if (!table || !box) return;

    let widest = 0;
    for (const cell of table.querySelectorAll<HTMLElement>(`[data-col="${column}"]`)) {
      // A copy of the cell's content, laid out without a width limit.
      const probe = document.createElement("div");
      probe.className = cell.className;
      probe.style.cssText =
        "position:absolute;left:0;top:0;visibility:hidden;width:max-content;white-space:nowrap;overflow:visible";
      for (const child of cell.childNodes) {
        if (child instanceof HTMLElement && "resizeHandle" in child.dataset) continue;
        if (child instanceof HTMLElement && "dropMarker" in child.dataset) continue;
        probe.append(child.cloneNode(true));
      }
      box.append(probe);
      widest = Math.max(widest, probe.getBoundingClientRect().width);
      probe.remove();
    }
    if (widest > 0) {
      keepWidthsOnScreen();
      columns.setWidths({ [column]: Math.ceil(widest) + 2 });
    }
  }

  /** Lets a header be dragged onto another one to move its column there. */
  function dragProps(column: MovableColumn) {
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        if (resizingRef.current) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        // Firefox starts no drag without data.
        event.dataTransfer.setData("text/plain", HEADERS[column].label);
        setDragging(column);
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragging) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = event.currentTarget.getBoundingClientRect();
        const side = event.clientX < rect.left + rect.width / 2 ? "before" : "after";
        if (dropAt?.column !== column || dropAt.side !== side) setDropAt({ column, side });
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        if (dragging && dropAt) columns.move(dragging, dropAt.column, dropAt.side);
        setDragging(null);
        setDropAt(null);
      },
      onDragEnd: () => {
        setDragging(null);
        setDropAt(null);
      },
    };
  }

  function headerCell(column: SizableColumn) {
    const { label, sort: sortKey } = HEADERS[column];
    const movable = column !== "tcId";
    const marker =
      movable && dragging && dragging !== column && dropAt?.column === column ? dropAt.side : null;

    return (
      <TableHead
        key={column}
        data-col={column}
        className={cn(
          "relative overflow-hidden",
          movable && "cursor-grab active:cursor-grabbing",
          dragging === column && "opacity-50",
        )}
        {...(movable ? dragProps(column) : {})}
      >
        {sortKey ? (
          // Not a <button>: Firefox will not start a drag from one.
          <span
            role="button"
            tabIndex={0}
            onClick={() => toggleSort(sortKey)}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleSort(sortKey);
              }
            }}
            className="inline-flex max-w-full cursor-pointer items-center rounded-sm font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="truncate">{label}</span>
            <SortIcon column={sortKey} />
          </span>
        ) : (
          <span className="block truncate">{label}</span>
        )}

        {marker && (
          <span
            data-drop-marker
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-primary",
              marker === "before" ? "left-0" : "right-0",
            )}
          />
        )}

        <span
          data-resize-handle
          aria-hidden
          title="Drag to resize · double-click to fit"
          onPointerDown={(event) => startResize(column, event)}
          onDoubleClick={() => autoFit(column)}
          className={cn(
            "absolute inset-y-0 right-0 z-10 flex w-2 cursor-col-resize touch-none justify-end",
            "after:my-2 after:block after:w-px after:bg-border after:opacity-0 after:transition-opacity group-hover/head:after:opacity-100",
            "hover:after:w-0.5 hover:after:bg-primary hover:after:opacity-100",
            liveWidth?.column === column && "after:w-0.5 after:bg-primary after:opacity-100",
          )}
        />
      </TableHead>
    );
  }

  function bodyCell(column: MovableColumn, testCase: TestCaseListItem) {
    let className: string | undefined;
    let content: ReactNode;

    switch (column) {
      case "module":
        className = "text-sm text-muted-foreground";
        content = (
          <>
            {testCase.module.name}
            {testCase.subModule && (
              <span className="block text-xs text-foreground/80">› {testCase.subModule}</span>
            )}
          </>
        );
        break;
      case "title":
        content = (
          <>
            <Link href={`/projects/${projectId}/test-cases/${testCase.id}`} className="font-medium">
              {testCase.title}
            </Link>
            <CaseMarkers testCase={testCase} />
          </>
        );
        break;
      case "testType":
        content = <TestTypeBadge testType={testCase.testType} />;
        break;
      case "priority":
        content = <PriorityBadge priority={testCase.priority} />;
        break;
      case "platform":
        content = <PlatformBadge platform={testCase.platform} site={testCase.site} />;
        break;
      case "status":
        content = <CaseStatus testCase={testCase} />;
        break;
      case "updatedAt":
        className = "whitespace-nowrap text-xs text-muted-foreground";
        content = formatRelative(testCase.lastExecutedAt ?? testCase.updatedAt);
        break;
      case "createdBy":
        className = "text-sm text-muted-foreground";
        content = testCase.createdBy?.name ?? "—";
        break;
      case "createdAt":
        className = "whitespace-nowrap text-xs text-muted-foreground";
        content = <LocalTime value={testCase.createdAt} dateOnly />;
        break;
    }

    return (
      <TableCell key={column} data-col={column} className={cn("overflow-hidden", className)}>
        {content}
      </TableCell>
    );
  }

  /** Undo a delete: bring the cases straight back from the Trash. */
  async function restore(ids: string[]) {
    try {
      const { restored } = await api.post<{ restored: number }>(
        `/api/projects/${projectId}/trash/restore`,
        { ids },
      );
      toast.success(`Restored ${restored} test case${restored === 1 ? "" : "s"}`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await api.delete(`/api/test-cases/${deleting.id}`);
      const { id } = deleting;
      toast.success(`Moved ${deleting.tcId} to the Trash`, {
        action: { label: "Undo", onClick: () => void restore([id]) },
      });
      setDeleting(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  }

  if (page.total === 0) {
    return (
      <EmptyState
        icon={ClipboardList}
        title="No test cases found"
        description={
          canManage
            ? "Import an Excel file or add a test case manually. If you expected results here, try clearing the filters."
            : "No test cases match the current filters."
        }
      />
    );
  }

  return (
    <div data-tour="cases-table" className="space-y-4">
      {canManage && selectedCases.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 px-4 py-2.5">
          <span className="text-sm font-medium">
            {selectedCases.length} selected
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelected(new Set())}
          >
            Clear
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            disabled={!selectedCases.some((item) => item.script)}
            title={
              selectedCases.some((item) => item.script)
                ? undefined
                : "None of the selected cases has a script yet"
            }
            onClick={() => setBulkRunOpen(true)}
          >
            <Play className="mr-2 size-4" />
            Run selected
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!selectedCases.some((item) => item.script)}
            title={
              selectedCases.some((item) => item.script)
                ? "The selected cases' scripts as a Playwright project (.zip)"
                : "None of the selected cases has a script yet"
            }
            onClick={() =>
              void downloadProjectScripts(
                projectId,
                selectedCases.filter((item) => item.script).map((item) => item.id),
              )
            }
          >
            <Download className="mr-2 size-4" />
            Download scripts
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCopyOpen(true)}
          >
            <Copy className="mr-2 size-4" />
            Copy to project
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setSubModuleOpen(true)}
          >
            <FolderTree className="mr-2 size-4" />
            Set sub-module
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setBulkWriteOpen(true)}
          >
            <Sparkles className="mr-2 size-4" />
            Write scripts with AI
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => setBulkDeleteOpen(true)}
          >
            <Trash2 className="mr-2 size-4" />
            Delete selected
          </Button>
        </div>
      )}

      <div className="rounded-lg border bg-background">
        <Table
          ref={tableRef}
          containerClassName={SCROLL_BOX}
          className={fixedLayout ? "table-fixed" : undefined}
          style={fixedLayout ? { width: tableWidth } : undefined}
        >
          <colgroup>
            {canManage && <col style={{ width: CHECKBOX_WIDTH }} />}
            {dataColumns.map((column) => (
              <col key={column} style={{ width: widthOf(column) }} />
            ))}
            <col style={{ width: titleWidth === undefined ? ACTIONS_WIDTH : undefined }} />
          </colgroup>
          <TableHeader className={cn(STICKY_HEADER, "bg-background")}>
            <TableRow className="group/head">
              {canManage && (
                <TableHead className="pl-4">
                  <Checkbox
                    checked={
                      allSelected
                        ? true
                        : selectedCases.length > 0
                          ? "indeterminate"
                          : false
                    }
                    onCheckedChange={(checked) =>
                      setSelected(
                        checked === true
                          ? new Set(page.items.map((item) => item.id))
                          : new Set(),
                      )
                    }
                    aria-label="Select all test cases on this page"
                  />
                </TableHead>
              )}

              {dataColumns.map(headerCell)}

              <TableHead className="text-right">
                {/* Above the rows' own menus: which columns the list shows. */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="relative size-8"
                      aria-label="Choose columns"
                      title="Choose columns"
                    >
                      <Settings2 className="size-4" />
                      {columns.customized && (
                        <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" aria-hidden />
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuLabel>Columns</DropdownMenuLabel>
                    <DropdownMenuCheckboxItem checked disabled>
                      TC ID
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuCheckboxItem checked disabled>
                      Test Case
                    </DropdownMenuCheckboxItem>
                    {OPTIONAL_COLUMNS.map((column) => (
                      <DropdownMenuCheckboxItem
                        key={column.key}
                        checked={columns.isShown(column.key)}
                        // Stay open to pick several.
                        onSelect={(event) => event.preventDefault()}
                        onCheckedChange={(checked) => columns.setShown(column.key, checked === true)}
                      >
                        {column.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={columns.hiddenCount === 0} onSelect={columns.showAll}>
                      Show all columns
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!columns.customized} onSelect={columns.reset}>
                      Reset columns
                    </DropdownMenuItem>
                    <p className="px-2 pb-1.5 pt-1 text-xs text-muted-foreground">
                      Drag a header to move it, or its edge to resize. Double-click the edge to fit.
                    </p>
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableHead>
            </TableRow>
          </TableHeader>

          <TableBody className={isPending ? "opacity-60 transition-opacity" : ""}>
            {page.items.map((testCase) => (
              // Whole row navigates, matching the project list. The cells that
              // hold their own controls stop the click from bubbling.
              <TableRow
                key={testCase.id}
                className="cursor-pointer"
                data-state={selectedIds.has(testCase.id) ? "selected" : undefined}
                onClick={() =>
                  router.push(
                    `/projects/${projectId}/test-cases/${testCase.id}`,
                  )
                }
              >
                {canManage && (
                  <TableCell className="pl-4" onClick={(event) => event.stopPropagation()}>
                    <Checkbox
                      checked={selectedIds.has(testCase.id)}
                      onCheckedChange={(checked) =>
                        toggleRow(testCase.id, checked === true)
                      }
                      aria-label={`Select ${testCase.tcId}`}
                    />
                  </TableCell>
                )}

                <TableCell data-col="tcId" className="overflow-hidden font-mono text-xs">
                  <Link
                    href={`/projects/${projectId}/test-cases/${testCase.id}`}
                    className="inline-flex items-center gap-1.5"
                  >
                    {testCase.tcId}
                    {testCase.script ? (
                      <span title="Has an automation script" aria-label="Automated">
                        <Bot className="size-3.5 text-primary" aria-hidden />
                      </span>
                    ) : (
                      testCase.aiScriptStarted && (
                        <span
                          title="The AI has started a script — not saved yet"
                          aria-label="Automation in progress"
                        >
                          <Bot className="size-3.5 text-muted-foreground/60" aria-hidden />
                        </span>
                      )
                    )}
                  </Link>
                </TableCell>

                {shownColumns.map((column) => bodyCell(column, testCase))}

                <TableCell className="text-right" onClick={(event) => event.stopPropagation()}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`Actions for ${testCase.tcId}`}
                      >
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setQuickViewId(testCase.id)}>
                        <Eye className="mr-2 size-4" />
                        Quick view
                      </DropdownMenuItem>
                      {hasBugToReport(testCase) && (
                        <DropdownMenuItem onSelect={() => void copyBugReportFor(testCase.id)}>
                          <ClipboardCopy className="mr-2 size-4" />
                          Copy bug report
                        </DropdownMenuItem>
                      )}
                      {canManage && (
                      <DropdownMenuItem
                        onSelect={() => {
                          setEditing(testCase);
                          setFormOpen(true);
                        }}
                      >
                        <Pencil className="mr-2 size-4" />
                        Edit
                      </DropdownMenuItem>
                      )}
                      {canManage && testCase.script && (
                        <DropdownMenuItem onSelect={() => void downloadCaseScript(testCase.id)}>
                          <Download className="mr-2 size-4" />
                          Download script
                        </DropdownMenuItem>
                      )}
                      {canManage && (
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={() => setDeleting(testCase)}
                      >
                        <Trash2 className="mr-2 size-4" />
                        Delete
                      </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <PaginationControls
        page={page.page}
        pageSize={page.pageSize}
        total={page.total}
        totalPages={page.totalPages}
        disabled={isPending}
        onPageChange={(next) => setParams({ page: next })}
        onPageSizeChange={(size) => setParams({ pageSize: size, page: 1 })}
      />

      <TestCaseQuickView
          projectId={projectId}
          items={page.items}
          openId={quickViewId}
          onOpenChange={setQuickViewId}
          canManage={canManage}
          onEdit={(testCase) => {
            setQuickViewId(null);
            setEditing(testCase);
            setFormOpen(true);
          }}
        />

      {canManage && (
        <TestCaseFormDialog
          projectId={projectId}
          modules={modules}
          subModules={subModules}
          platforms={platforms}
          testCaseId={editing?.id}
          open={formOpen}
          onOpenChange={(next) => {
            setFormOpen(next);
            if (!next) setEditing(null);
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`Delete ${deleting?.tcId}?`}
        description="It moves to the project's Trash with its history, comments and script, and can be restored from there."
        confirmLabel="Move to Trash"
        onConfirm={handleDelete}
      />

      {canManage && (
        <NewRunDialog
          projectId={projectId}
          environments={environments}
          signInCases={signInCases}
          testCaseIds={selectedCases.filter((item) => item.script).map((item) => item.id)}
          open={bulkRunOpen}
          onOpenChange={setBulkRunOpen}
        />
      )}

      {canManage && (
        <BulkWriteDialog
          projectId={projectId}
          cases={selectedCases.map((item) => ({
            id: item.id,
            tcId: item.tcId,
            platform: item.platform,
            hasScript: Boolean(item.script),
          }))}
          environments={environments}
          open={bulkWriteOpen}
          onOpenChange={setBulkWriteOpen}
          onStarted={(result) => {
            toast.success(
              `The AI is writing ${result.queued.length} script${result.queued.length === 1 ? "" : "s"}`,
              {
                description: result.skipped.length
                  ? `Skipped: ${result.skipped
                      .slice(0, 4)
                      .map((s) => `${s.tcId} (${s.reason})`)
                      .join(", ")}${result.skipped.length > 4 ? "…" : ""}`
                  : undefined,
              },
            );
            setSelected(new Set());
            router.refresh();
          }}
        />
      )}

      {canManage && copyOpen && (
        <CopyToProjectDialog
          projectId={projectId}
          selectedIds={selectedCases.map((item) => item.id)}
          open={copyOpen}
          onOpenChange={setCopyOpen}
          onCopied={() => setSelected(new Set())}
        />
      )}

      {canManage && (
        <SubModuleDialog
          projectId={projectId}
          cases={selectedCases}
          subModules={subModules}
          open={subModuleOpen}
          onOpenChange={setSubModuleOpen}
          onSaved={() => {
            setSelected(new Set());
            router.refresh();
          }}
        />
      )}

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Delete ${selectedCases.length} test case${selectedCases.length === 1 ? "" : "s"}?`}
        description={
          <div className="space-y-2">
            <p>
              They move to the project&apos;s Trash with their history, comments
              and scripts, and can be restored from there.
            </p>
            {/* Spelling out the IDs makes an accidental select-all obvious
                before the click, not after. */}
            <p className="font-mono text-xs">
              {selectedCases
                .slice(0, 10)
                .map((item) => item.tcId)
                .join(", ")}
              {selectedCases.length > 10 &&
                ` and ${selectedCases.length - 10} more`}
            </p>
          </div>
        }
        confirmLabel="Move to Trash"
        onConfirm={handleBulkDelete}
      />
    </div>
  );
}

/** Its latest result failed or was blocked: worth a bug report. */
function hasBugToReport(testCase: TestCaseListItem): boolean {
  return testCase.status === "FAILED" || testCase.status === "BLOCKED";
}

/** Under the title: a requirement it verifies changed since it was written. */
function CaseMarkers({ testCase }: { testCase: TestCaseListItem }) {
  if (!testCase.requirementChanged) return null;
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
      {testCase.requirementChanged && (
        <span
          className="inline-flex items-center gap-1 font-medium text-status-blocked"
          title="A requirement this case verifies changed since — open it to check"
        >
          <TriangleAlert className="size-3" aria-hidden />
          Requirement changed
        </span>
      )}
    </span>
  );
}

/** The result, then where the fix has got to. */
function CaseStatus({ testCase }: { testCase: TestCaseListItem }) {
  return (
    // Two facts from two people, so they are separated rather than merged into one pill.
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <StatusBadge status={testCase.status} />
      {/* The result above is the client's, from their UAT checklist. */}
      {testCase.clientResult && (
        <span
          className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-muted-foreground"
          title={[
            `${testCase.clientResult.tester} (client)`,
            testCase.clientResult.testedOn && `tested ${testCase.clientResult.testedOn}`,
            testCase.clientResult.remarks,
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <span aria-hidden>•</span>
          <UserCheck className="size-3.5" aria-hidden />
          Client
        </span>
      )}
      {testCase.fixStatus !== "NONE" && (
        <>
          <span className="text-muted-foreground" aria-hidden>
            •
          </span>
          <span
            className={cn("whitespace-nowrap text-xs font-medium", FIX_STATUS_TEXT[testCase.fixStatus])}
          >
            {FIX_STATUS_SHORT_LABELS[testCase.fixStatus]}
          </span>
        </>
      )}
    </div>
  );
}
