"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Layers,
  Merge,
  MoreHorizontal,
  Package,
  PackagePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useQueryParams } from "@/hooks/use-query-params";
import { cn } from "@/lib/utils";
import { EXECUTION_STATUS_LABELS } from "@/lib/constants";
import { LIST_QUERY_COOKIE } from "@/features/test-cases/list-query";
import { storedString } from "@/features/test-cases/column-settings";
import {
  CASES_MOVED_EVENT,
  droppedCases,
  isDraggingCases,
} from "@/features/test-cases/drag-cases";
import { api, errorMessage } from "@/utils/api-client";
import { splitIaCode } from "@/utils/ia-placement";
import type {
  CaseTreeCounts,
  CaseTreeDto,
  ExecutionStatus,
} from "@wetestcase/dto";

import {
  FolderNameDialog,
  MergeModuleDialog,
  MoveModuleDialog,
  type FolderAction,
} from "./folder-dialogs";
import { LinkToIaDialog } from "./link-to-ia-dialog";
import { OrganizeByIaDialog } from "./organize-by-ia-dialog";
import { RenameToIaDialog } from "./rename-to-ia-dialog";

/** The sub-module filter's value for cases that have none (as in TestCaseFilters). */
const NO_SUB_MODULE = "-";

/** "1": collapsed to the rail, in this browser. */
const collapsedStore = storedString("wtc:folder-panel-collapsed");
/** The panel's width in px, in this browser. */
// v2: the default grew to 320px; a width saved for the old default is dropped.
const widthStore = storedString("wtc:folder-panel-width-v2");
const DEFAULT_WIDTH = 320;
const MIN_WIDTH = 200;
const MAX_WIDTH = 520;

const clampWidth = (value: number) =>
  Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(value)));

/** The latest results in words, for the row's tooltip. */
function resultsTitle(counts: CaseTreeCounts) {
  const order: ExecutionStatus[] = ["PASSED", "FAILED", "BLOCKED", "NOT_RUN"];
  return order
    .filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} ${EXECUTION_STATUS_LABELS[key]}`)
    .join(" · ");
}

/*
 * Both panels carry `!mt-0`: the page lays out its children with space-y-6,
 * whose top margin would push this fixed column down and show the page's
 * grey background above it.
 */

/** The rail's width, as the collapsed panel is docked. */
const RAIL_WIDTH = 56;

/**
 * Tells the app layout how wide the docked column is, so the page beside it
 * starts after it (see `DOCKED_PANEL_VAR` in the layout).
 */
function useDockedWidth(width: number) {
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--docked-panel-w", `${width}px`);
    return () => {
      root.style.removeProperty("--docked-panel-w");
    };
  }, [width]);
}

/** Where a drop puts cases: a module, and a sub-module or none (General). */
type DropTarget = { moduleId: string; subModule: string | null; label: string };

/** The drag payload's type for a module dragged onto a folder: its id. */
const MODULE_DRAG_TYPE = "application/x-wtc-module";
/** The drag payload's type for a folder dragged onto another to take its place: its id. */
const FOLDER_DRAG_TYPE = "application/x-wtc-folder";

/** What a row accepts when something is dragged over it. */
type DropZone = {
  accepts: (event: React.DragEvent) => boolean;
  /**
   * `after`: dropped on the lower half of the row. Only reordering uses it
   * (see `reorders`).
   */
  drop: (event: React.DragEvent, after: boolean) => void;
  /** The drag puts the thing before or after this row, not inside it: shown as a line. */
  reorders?: (event: React.DragEvent) => boolean;
};

/** Where a drag over a row would land: inside it (a box), or above or below it (a line). */
type Over = "inside" | "before" | "after" | null;

/** Accepts what the zone takes, and shows where it would land while one is over it. */
function useDropZone(zone: DropZone | undefined) {
  const [over, setOver] = useState<Over>(null);
  if (!zone) return { over: null as Over, props: {} };
  const where = (event: React.DragEvent): Over => {
    if (!zone.reorders?.(event)) return "inside";
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2 ? "after" : "before";
  };
  return {
    over,
    props: {
      onDragOver: (event: React.DragEvent) => {
        if (!zone.accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const next = where(event);
        if (next !== over) setOver(next);
      },
      onDragLeave: (event: React.DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
      },
      onDrop: (event: React.DragEvent) => {
        const at = where(event);
        setOver(null);
        if (!zone.accepts(event)) return;
        event.preventDefault();
        zone.drop(event, at === "after");
      },
    },
  };
}

function Row({
  icon,
  label,
  counts,
  active,
  onClick,
  muted,
  strong,
  showPassed,
  menu,
  zone,
  dragModuleId,
  dragFolderId,
}: {
  icon: React.ReactNode;
  label: string;
  counts: CaseTreeCounts;
  active: boolean;
  onClick: () => void;
  muted?: boolean;
  /** A folder's row: its name in bold. */
  strong?: boolean;
  /** Shows "N passed / total" instead of the count: folders and All test cases. */
  showPassed?: boolean;
  menu?: React.ReactNode;
  zone?: DropZone;
  /** Lets the row be dragged onto a folder. */
  dragModuleId?: string;
  /** Lets a folder's row be dragged onto another folder, to take its place. */
  dragFolderId?: string;
}) {
  const drop = useDropZone(zone);
  // "1.1 Enter Verification Code": the IA code in grey, so the name reads first.
  const { code, label: name } = splitIaCode(label);
  return (
    <div
      {...drop.props}
      draggable={Boolean(dragModuleId ?? dragFolderId)}
      onDragStart={
        dragModuleId || dragFolderId
          ? (event) => {
              event.dataTransfer.effectAllowed = "move";
              if (dragModuleId) event.dataTransfer.setData(MODULE_DRAG_TYPE, dragModuleId);
              else event.dataTransfer.setData(FOLDER_DRAG_TYPE, dragFolderId!);
            }
          : undefined
      }
      className={cn(
        "group/row relative flex min-w-0 flex-1 items-start rounded-md transition-colors",
        active ? "bg-primary/10 text-primary" : "hover:bg-muted",
        drop.over === "inside" && "bg-primary/15 ring-2 ring-primary/50",
      )}
    >
      {(drop.over === "before" || drop.over === "after") && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary",
            drop.over === "before" ? "-top-[2px]" : "-bottom-[2px]",
          )}
        />
      )}
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? "true" : undefined}
        className="min-w-0 flex-1 px-2 py-1 text-left text-sm"
      >
        <span className="flex items-center gap-1.5">
          <span className="shrink-0 text-muted-foreground">{icon}</span>
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              (active || strong) && "font-medium",
              muted && !active && "text-muted-foreground",
            )}
            title={label}
          >
            {code && (
              <span className="mr-1.5 font-mono text-xs font-normal text-muted-foreground">
                {code}
              </span>
            )}
            {name}
          </span>
          <span
            className={cn(
              "shrink-0 tabular-nums text-xs text-muted-foreground",
              menu &&
                "group-focus-within/row:invisible group-hover/row:invisible",
            )}
            title={resultsTitle(counts)}
          >
            {showPassed ? (
              <>
                <span className={cn(counts.PASSED > 0 && "text-status-passed")}>
                  {counts.PASSED} passed
                </span>{" "}
                / {counts.total}
              </>
            ) : (
              counts.total
            )}
          </span>
        </span>
      </button>
      {menu && (
        <div className="absolute right-0.5 top-0.5 opacity-0 focus-within:opacity-100 group-hover/row:opacity-100">
          {menu}
        </div>
      )}
    </div>
  );
}

function RowMenu({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          aria-label={`Actions for ${label}`}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The chevron that opens or closes a row; kept in place, hidden, when there is nothing inside. */
function Toggle({
  label,
  expanded,
  hasChildren,
  onClick,
}: {
  label: string;
  expanded: boolean;
  hasChildren: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cn(
        "mt-1 rounded p-0.5 text-muted-foreground hover:bg-muted",
        !hasChildren && "invisible",
      )}
      aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
      aria-expanded={expanded}
      tabIndex={hasChildren ? 0 : -1}
      onClick={onClick}
    >
      {expanded ? (
        <ChevronDown className="h-3.5 w-3.5" />
      ) : (
        <ChevronRight className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

/** "1.1 Common OTP rules" → "1.1"; otherwise the first letters. */
const railLabel = (name: string) =>
  name.match(/^\d+(?:\.\d+)*/)?.[0] ?? name.slice(0, 3);

/** One folder or module on the collapsed rail: its number (or first letters), the name on hover. */
function RailItem({
  icon,
  name,
  count,
  active,
  onClick,
  zone,
}: {
  icon: React.ReactNode;
  name: string;
  count: number;
  active: boolean;
  onClick: () => void;
  zone?: DropZone;
}) {
  const drop = useDropZone(zone);
  return (
    <button
      type="button"
      {...drop.props}
      onClick={onClick}
      title={`${name} (${count})`}
      aria-label={`${name}, ${count} test cases`}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full flex-col items-center rounded-md px-1 py-1.5 text-[11px] leading-tight transition-colors",
        active
          ? "bg-primary/10 font-medium text-primary"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
        drop.over && "bg-primary/15 ring-2 ring-primary/50",
      )}
    >
      {icon}
      <span className="w-full truncate text-center">{railLabel(name)}</span>
    </button>
  );
}

/**
 * The test case list's navigator, beside it: folders, each grouping modules
 * ("Authentication" → "1.1 Login 2FA"), then the modules in no folder; inside
 * a module its sub-modules (General holds the cases in none). Each shows a
 * count and — once run — the latest results. A folder only groups: clicking
 * it opens or closes it. Choosing a module or sub-module sets those filters,
 * so the URL, the Excel export and the bulk actions follow it. QA manage them here — new, rename, merge, delete (empty
 * modules only), drag a module onto a folder — and drag cases from the list
 * onto a module or sub-module to move them.
 *
 * It starts narrow, can be widened by dragging its edge, and collapses to a
 * rail of folder and module numbers; both are remembered in this browser.
 * Hidden below lg, where the filter bar's selects do the same.
 */
export function FolderPanel({
  projectId,
  tree,
  total,
  canManage,
  canOrganize,
}: {
  projectId: string;
  tree: CaseTreeDto;
  /** Every case in the project, for "All test cases". */
  total: CaseTreeCounts;
  canManage: boolean;
  /** The project has an IA to organize by. */
  canOrganize: boolean;
}) {
  const router = useRouter();
  const { get, setParams } = useQueryParams({ rememberAs: LIST_QUERY_COOKIE });
  const moduleId = get("moduleId", "ALL");
  const subModule = get("subModule", "ALL");
  const [action, setAction] = useState<FolderAction | null>(null);

  const collapsed =
    useSyncExternalStore(
      collapsedStore.subscribe,
      collapsedStore.read,
      () => "",
    ) === "1";
  const storedWidth = Number(
    useSyncExternalStore(widthStore.subscribe, widthStore.read, () => ""),
  );
  const savedWidth = storedWidth > 0 ? clampWidth(storedWidth) : DEFAULT_WIDTH;
  // While dragging the edge: the live width, saved on release.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const width = dragWidth ?? savedWidth;
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  useDockedWidth(collapsed ? RAIL_WIDTH : width);

  useEffect(() => {
    if (dragWidth === null) return;
    const move = (event: PointerEvent) => {
      if (!drag.current) return;
      setDragWidth(
        clampWidth(
          drag.current.startWidth + event.clientX - drag.current.startX,
        ),
      );
    };
    const up = () => {
      drag.current = null;
      setDragWidth((last) => {
        if (last !== null) widthStore.write(String(last));
        return null;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [dragWidth]);

  const folderIds = new Set(tree.folders.map((folder) => folder.id));
  // A folder just moved shows in its new place before the page catches up.
  const [folderOrder, setFolderOrder] = useState<string[] | null>(null);
  const serverOrder = tree.folders.map((folder) => folder.id).join();
  useEffect(() => setFolderOrder(null), [serverOrder]);
  const folders = folderOrder
    ? folderOrder.flatMap((id) => tree.folders.filter((folder) => folder.id === id))
    : tree.folders;
  const modulesIn = (id: string) =>
    tree.modules.filter((mod) => mod.folderId === id);
  const ungrouped = tree.modules.filter(
    (mod) => !mod.folderId || !folderIds.has(mod.folderId),
  );

  // Only the chosen folder and module open at first, so they read at a glance.
  const [open, setOpen] = useState<Set<string>>(() => {
    const chosen = tree.modules.find((mod) => mod.id === moduleId);
    return new Set(
      [moduleId, chosen?.folderId ?? null].filter(
        (id): id is string => Boolean(id) && id !== "ALL",
      ),
    );
  });
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const expand = (...ids: string[]) =>
    setOpen((prev) => new Set([...prev, ...ids]));

  async function moveHere(target: DropTarget, ids: string[]) {
    try {
      const result = await api.post<{ updated: number }>(
        `/api/projects/${projectId}/test-cases/move`,
        {
          ids,
          moduleId: target.moduleId,
          subModule: target.subModule ?? "",
        },
      );
      toast.success(
        `Moved ${result.updated} test case${result.updated === 1 ? "" : "s"} to ${target.label}`,
      );
      window.dispatchEvent(new Event(CASES_MOVED_EVENT));
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function moveModule(
    id: string,
    toFolder: { id: string; name: string },
  ) {
    const mod = tree.modules.find((m) => m.id === id);
    if (!mod || mod.folderId === toFolder.id) return;
    try {
      await api.post(`/api/modules/${id}/folder`, { folderId: toFolder.id });
      toast.success(`Moved "${mod.name}" to "${toFolder.name}"`);
      expand(toFolder.id);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  /**
   * Puts a folder at `position` among the other folders (0 first). The panel
   * shows the new order at once and saves it; a failure puts it back.
   */
  async function moveFolder(id: string, position: number) {
    const others = folders.filter((folder) => folder.id !== id).map((folder) => folder.id);
    const next = [...others.slice(0, position), id, ...others.slice(position)];
    if (next.join() === folders.map((folder) => folder.id).join()) return;
    setFolderOrder(next);
    try {
      await api.post(`/api/module-folders/${id}/move`, { position });
      router.refresh();
    } catch (error) {
      setFolderOrder(null);
      toast.error(errorMessage(error));
    }
  }

  /** A folder dropped above or below another goes there. */
  function dropFolder(id: string, onto: string, after: boolean) {
    if (id === onto) return;
    const others = folders.filter((folder) => folder.id !== id);
    const at = others.findIndex((folder) => folder.id === onto);
    if (at >= 0) void moveFolder(id, at + (after ? 1 : 0));
  }

  async function removeSubModule(ofModule: string, name: string) {
    try {
      await api.post(`/api/projects/${projectId}/test-cases/sub-module`, {
        moduleId: ofModule,
        from: name,
      });
      toast.success(`Removed "${name}"; its cases are in General`);
      if (moduleId === ofModule && subModule === name)
        setParams({ subModule: null });
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function deleteModule(id: string, name: string) {
    try {
      await api.delete(`/api/modules/${id}?onlyIfEmpty=1`);
      toast.success(`Deleted "${name}"`);
      if (moduleId === id) setParams({ moduleId: null, subModule: null });
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function deleteFolder(id: string, name: string) {
    try {
      await api.delete(`/api/module-folders/${id}`);
      toast.success(`Deleted "${name}"; its modules are in no folder now`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  const casesZone = (
    id: string,
    name: string,
    sub: string | null,
  ): DropZone | undefined =>
    canManage
      ? {
          accepts: isDraggingCases,
          drop: (event) => {
            const ids = droppedCases(event);
            if (ids)
              void moveHere(
                {
                  moduleId: id,
                  subModule: sub,
                  label: `${name} › ${sub ?? "General"}`,
                },
                ids,
              );
          },
        }
      : undefined;
  const modulesZone = (folder: {
    id: string;
    name: string;
  }): DropZone | undefined =>
    canManage
      ? {
          accepts: (event) =>
            event.dataTransfer.types.includes(MODULE_DRAG_TYPE) ||
            event.dataTransfer.types.includes(FOLDER_DRAG_TYPE),
          reorders: (event) => event.dataTransfer.types.includes(FOLDER_DRAG_TYPE),
          drop: (event, after) => {
            const folderId = event.dataTransfer.getData(FOLDER_DRAG_TYPE);
            if (folderId) return dropFolder(folderId, folder.id, after);
            const id = event.dataTransfer.getData(MODULE_DRAG_TYPE);
            if (id) void moveModule(id, folder);
          },
        }
      : undefined;

  // A folder only groups modules: clicking it opens or closes it, and the
  // list is filtered by module, never by folder.
  const showModule = (id: string, sub: string | null = null) =>
    setParams({ moduleId: id, subModule: sub });

  const dialogs = (
    <>
      <FolderNameDialog
        projectId={projectId}
        action={action}
        onClose={() => setAction(null)}
      />
      <MergeModuleDialog
        action={action}
        modules={tree.modules.map((mod) => ({
          id: mod.id,
          name: mod.name,
          count: mod.total,
        }))}
        onClose={() => setAction(null)}
        onMerged={(fromId) => {
          if (moduleId === fromId)
            setParams({ moduleId: null, subModule: null });
        }}
      />
      <MoveModuleDialog
        action={action}
        folders={tree.folders}
        onClose={() => setAction(null)}
      />
    </>
  );

  if (collapsed) {
    return (
      <aside
        data-docked-panel
        className="fixed inset-y-0 left-[4.5rem] z-20 !mt-0 hidden border-r bg-background lg:block"
        style={{ width: RAIL_WIDTH }}
        aria-label="Folders"
      >
        <div className="flex h-full flex-col items-stretch gap-1 p-1 pt-3">
          <Button
            variant="ghost"
            size="icon"
            className="mx-auto h-8 w-8"
            aria-label="Show folders"
            title="Show folders"
            onClick={() => collapsedStore.write("")}
          >
            <PanelLeftOpen className="h-4 w-4" />
          </Button>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto border-t pt-1">
            <button
              type="button"
              onClick={() => setParams({ moduleId: null, subModule: null })}
              title={`All test cases (${total.total})`}
              aria-label="All test cases"
              className={cn(
                "flex w-full flex-col items-center rounded-md px-1 py-1.5 text-[11px] transition-colors",
                moduleId === "ALL"
                  ? "bg-primary/10 font-medium text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Layers className="mb-0.5 h-4 w-4" />
              All
            </button>
            {tree.folders.map((folder) => (
              <RailItem
                key={folder.id}
                icon={<Folder className="mb-0.5 h-4 w-4" />}
                name={folder.name}
                count={folder.total}
                active={false}
                // On the rail: open the panel with the folder's modules showing.
                onClick={() => {
                  expand(folder.id);
                  collapsedStore.write("");
                }}
                zone={modulesZone(folder)}
              />
            ))}
            {ungrouped.map((mod) => (
              <RailItem
                key={mod.id}
                icon={<Package className="mb-0.5 h-4 w-4" />}
                name={mod.name}
                count={mod.total}
                active={mod.id === moduleId}
                onClick={() => showModule(mod.id)}
                zone={casesZone(mod.id, mod.name, null)}
              />
            ))}
          </div>
        </div>
        {dialogs}
      </aside>
    );
  }

  const renderModule = (mod: CaseTreeDto["modules"][number]) => {
    const expanded = open.has(mod.id);
    const hasSubs = mod.subModules.some((sub) => sub.name !== null);
    const isActive = moduleId === mod.id;
    return (
      <div key={mod.id}>
        <div className="flex items-start">
          <Toggle
            label={mod.name}
            expanded={expanded}
            hasChildren={hasSubs}
            onClick={() => toggle(mod.id)}
          />
          <Row
            icon={<Package className="h-3.5 w-3.5" />}
            label={mod.name}
            counts={mod}
            active={isActive && subModule === "ALL"}
            onClick={() => {
              showModule(mod.id);
              expand(mod.id);
            }}
            zone={casesZone(mod.id, mod.name, null)}
            dragModuleId={
              canManage && tree.folders.length > 0 ? mod.id : undefined
            }
            menu={
              canManage ? (
                <RowMenu label={mod.name}>
                  <DropdownMenuItem
                    onSelect={() =>
                      setAction({
                        kind: "rename-module",
                        id: mod.id,
                        name: mod.name,
                      })
                    }
                  >
                    <Pencil className="mr-2 h-3.5 w-3.5" /> Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={tree.folders.length === 0 && !mod.folderId}
                    onSelect={() =>
                      setAction({
                        kind: "move-module",
                        id: mod.id,
                        name: mod.name,
                        folderId: mod.folderId,
                      })
                    }
                  >
                    <FolderInput className="mr-2 h-3.5 w-3.5" /> Move to folder…
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={tree.modules.length < 2}
                    onSelect={() =>
                      setAction({
                        kind: "merge-module",
                        id: mod.id,
                        name: mod.name,
                        count: mod.total,
                      })
                    }
                  >
                    <Merge className="mr-2 h-3.5 w-3.5" /> Merge into…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={mod.total > 0}
                    className="text-destructive focus:text-destructive"
                    onSelect={() => void deleteModule(mod.id, mod.name)}
                  >
                    <Trash2 className="mr-2 h-3.5 w-3.5" />
                    {mod.total > 0 ? "Delete (empty modules only)" : "Delete"}
                  </DropdownMenuItem>
                </RowMenu>
              ) : undefined
            }
          />
        </div>
        {hasSubs && expanded && (
          <div className="ml-[9px] space-y-0.5 border-l pl-1.5">
            {mod.subModules.map((sub) => {
              const value = sub.name ?? NO_SUB_MODULE;
              const name = sub.name;
              return (
                <div key={value} className="flex">
                  <Row
                    icon={<CornerDownRight className="h-3 w-3" />}
                    label={name ?? "General"}
                    muted={name === null}
                    counts={sub}
                    active={isActive && subModule === value}
                    onClick={() => showModule(mod.id, value)}
                    zone={casesZone(mod.id, mod.name, name)}
                    menu={
                      canManage && name !== null ? (
                        <RowMenu label={name}>
                          <DropdownMenuItem
                            onSelect={() =>
                              setAction({
                                kind: "rename-sub",
                                moduleId: mod.id,
                                name,
                              })
                            }
                          >
                            <Pencil className="mr-2 h-3.5 w-3.5" /> Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void removeSubModule(mod.id, name)}
                          >
                            <Trash2 className="mr-2 h-3.5 w-3.5" /> Remove
                            (cases go to General)
                          </DropdownMenuItem>
                        </RowMenu>
                      ) : undefined
                    }
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      data-docked-panel
      className="fixed inset-y-0 left-[4.5rem] z-20 !mt-0 hidden border-r bg-background lg:block"
      style={{ width }}
      aria-label="Folders"
    >
      <div className="flex h-full flex-col">
        <div className="flex h-14 shrink-0 items-center gap-0.5 border-b pl-4 pr-2">
          <span className="flex-1 font-semibold">Folders</span>
          {canManage && (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                aria-label="New folder"
                title="New folder (groups modules)"
                onClick={() => setAction({ kind: "new-folder" })}
              >
                <FolderPlus className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                aria-label="New module"
                title="New module"
                onClick={() =>
                  setAction({ kind: "new-module", folderId: null })
                }
              >
                <PackagePlus className="h-4 w-4" />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="Collapse folders"
            title="Collapse folders"
            onClick={() => collapsedStore.write("1")}
          >
            <PanelLeftClose className="h-4 w-4" />
          </Button>
        </div>

        <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
          <div className="flex">
            <span className="w-[18px] shrink-0" />
            <Row
              icon={<Layers className="h-3.5 w-3.5" />}
              label="All test cases"
              showPassed
              counts={total}
              active={moduleId === "ALL" && subModule === "ALL"}
              onClick={() => setParams({ moduleId: null, subModule: null })}
            />
          </div>
          {folders.map((folder, folderIndex) => {
            const expanded = open.has(folder.id);
            const inside = modulesIn(folder.id);
            return (
              <div key={folder.id}>
                <div className="flex items-start">
                  <Toggle
                    label={folder.name}
                    expanded={expanded}
                    hasChildren={inside.length > 0}
                    onClick={() => toggle(folder.id)}
                  />
                  <Row
                    icon={
                      expanded && inside.length > 0 ? (
                        <FolderOpen className="h-3.5 w-3.5" />
                      ) : (
                        <Folder className="h-3.5 w-3.5" />
                      )
                    }
                    label={folder.name}
                    strong
                    showPassed
                    counts={folder}
                    active={false}
                    onClick={() => toggle(folder.id)}
                    zone={modulesZone(folder)}
                    dragFolderId={canManage && folders.length > 1 ? folder.id : undefined}
                    menu={
                      canManage ? (
                        <RowMenu label={folder.name}>
                          <DropdownMenuItem
                            onSelect={() =>
                              setAction({
                                kind: "new-module",
                                folderId: folder.id,
                              })
                            }
                          >
                            <PackagePlus className="mr-2 h-3.5 w-3.5" /> New
                            module here
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              setAction({
                                kind: "rename-folder",
                                id: folder.id,
                                name: folder.name,
                              })
                            }
                          >
                            <Pencil className="mr-2 h-3.5 w-3.5" /> Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={folderIndex === 0}
                            onSelect={() => void moveFolder(folder.id, folderIndex - 1)}
                          >
                            <ArrowUp className="mr-2 h-3.5 w-3.5" /> Move up
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={folderIndex === folders.length - 1}
                            onSelect={() => void moveFolder(folder.id, folderIndex + 1)}
                          >
                            <ArrowDown className="mr-2 h-3.5 w-3.5" /> Move down
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() =>
                              void deleteFolder(folder.id, folder.name)
                            }
                          >
                            <Trash2 className="mr-2 h-3.5 w-3.5" /> Delete
                            (modules stay)
                          </DropdownMenuItem>
                        </RowMenu>
                      ) : undefined
                    }
                  />
                </div>
                {expanded && inside.length > 0 && (
                  <div className="ml-[9px] space-y-0.5 border-l pl-1.5">
                    {inside.map(renderModule)}
                  </div>
                )}
              </div>
            );
          })}
          {ungrouped.map(renderModule)}
          {tree.modules.length === 0 && tree.folders.length === 0 && (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              No folders or modules yet.
            </p>
          )}
        </nav>

        {canManage && canOrganize && (
          <div className="border-t p-1.5">
            <LinkToIaDialog projectId={projectId} />
            <OrganizeByIaDialog projectId={projectId} />
            <RenameToIaDialog projectId={projectId} />
          </div>
        )}
      </div>

      {/* Drag to widen or narrow; double-click for the default width. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize folders"
        title="Drag to resize · double-click to reset"
        className={cn(
          "absolute -right-1.5 top-0 h-full w-3 cursor-col-resize",
          "after:absolute after:left-[5px] after:top-0 after:h-full after:w-0.5 after:transition-colors",
          dragWidth !== null ? "after:bg-primary" : "hover:after:bg-primary/40",
        )}
        onPointerDown={(event) => {
          event.preventDefault();
          drag.current = { startX: event.clientX, startWidth: width };
          setDragWidth(width);
        }}
        onDoubleClick={() => widthStore.write("")}
      />
      {dialogs}
    </aside>
  );
}
