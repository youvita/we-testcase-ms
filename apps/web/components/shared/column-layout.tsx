"use client";

import {
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TableHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * Columns a person can resize and move, as in Excel, for any table.
 *
 * Drag a header's right edge to resize its column; double-click the edge to
 * fit its widest cell. Drag a header onto another to move its column there.
 * Until a column is first sized, the browser lays the table out as usual,
 * squeezing it to fit the screen; from then on the columns keep set widths
 * and the table scrolls sideways when wider than its box. Each table keeps
 * its layout in this browser under its own key.
 */

export type ColumnDef<K extends string> = {
  key: K;
  /** For the drag image and the auto-fit of an empty column. */
  label: string;
  /** Default width in pixels. The fill column has none. */
  width?: number;
  minWidth?: number;
  /** Takes the room the others leave, until sized by hand. One per table. */
  fill?: boolean;
  /** Stays first, where it is: it identifies the row. */
  pinned?: boolean;
  /** Shown only from this Tailwind breakpoint up, as its cells' classes say. */
  from?: "md" | "lg" | "xl";
};

type Layout<K extends string> = { order: K[]; widths: Partial<Record<K, number>> };

const MAX_WIDTH = 800;
const DEFAULT_MIN = 60;
/** The fill column never gets narrower than this while it fills the room. */
const FILL_MIN = 160;
/** A column after the data columns, absorbing the room once the fill column is sized. */
const TRAILING_MIN = 40;

const BREAKPOINTS = { md: 768, lg: 1024, xl: 1280 } as const;
const COL_CLASS = { md: "hidden md:table-column", lg: "hidden lg:table-column", xl: "hidden xl:table-column" } as const;

// ── Storage ─────────────────────────────────────────────────────────────────

const stores = new Map<string, ReturnType<typeof storedString>>();

/** A string kept in localStorage that components can subscribe to. */
function storedString(key: string) {
  const listeners = new Set<() => void>();
  return {
    read(): string {
      try {
        return window.localStorage.getItem(key) ?? "";
      } catch {
        return "";
      }
    },
    write(value: string) {
      try {
        if (value) window.localStorage.setItem(key, value);
        else window.localStorage.removeItem(key);
      } catch {
        // Private mode or storage full: the layout lasts until the page reloads.
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      // Another tab changing it.
      const onStorage = (event: StorageEvent) => event.key === key && listener();
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
      };
    },
  };
}

function storeFor(key: string) {
  let store = stores.get(key);
  if (!store) stores.set(key, (store = storedString(key)));
  return store;
}

function clamp<K extends string>(column: ColumnDef<K> | undefined, width: number): number {
  const min = column?.minWidth ?? (column?.fill ? FILL_MIN : DEFAULT_MIN);
  return Math.round(Math.min(MAX_WIDTH, Math.max(min, width)));
}

function parseLayout<K extends string>(raw: string, columns: ColumnDef<K>[]): Layout<K> {
  let stored: { order?: unknown; widths?: unknown } = {};
  try {
    if (raw) stored = JSON.parse(raw);
  } catch {
    // Unreadable: the defaults.
  }
  const movable = columns.filter((column) => !column.pinned).map((column) => column.key);

  const order: K[] = [];
  if (Array.isArray(stored.order)) {
    for (const key of stored.order) {
      if (movable.includes(key) && !order.includes(key)) order.push(key);
    }
  }
  // Columns added since the order was saved go where they would by default.
  for (const [index, key] of movable.entries()) {
    if (order.includes(key)) continue;
    const before = movable.slice(0, index).reverse().find((other) => order.includes(other));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, key);
  }

  const widths: Layout<K>["widths"] = {};
  if (stored.widths && typeof stored.widths === "object") {
    for (const [key, value] of Object.entries(stored.widths)) {
      const column = columns.find((c) => c.key === key);
      if (column && typeof value === "number" && Number.isFinite(value)) {
        widths[key as K] = clamp(column, value);
      }
    }
  }
  return { order, widths };
}

/** Which breakpoints the window is at or past, for columns shown only from one. */
function useBreakpoints() {
  const snapshot = useSyncExternalStore(
    (listener) => {
      window.addEventListener("resize", listener);
      return () => window.removeEventListener("resize", listener);
    },
    () =>
      (Object.keys(BREAKPOINTS) as (keyof typeof BREAKPOINTS)[])
        .filter((name) => window.innerWidth >= BREAKPOINTS[name])
        .join(","),
    // Every column shows on the server render, as the CSS would at full width.
    () => "md,lg,xl",
  );
  return snapshot;
}

// ── The hook ────────────────────────────────────────────────────────────────

/**
 * @param storageKey Where this table keeps its layout, e.g. "wtc:users-layout".
 * @param columns The data columns, in their default order.
 * @param options.shown Columns the person has hidden are left out; their place is kept.
 * @param options.leading Widths of the columns before the data columns (a checkbox).
 * @param options.trailing Width of a column after them (a row menu), if any.
 * @param options.fixed Set widths from the start, for a table too wide to squeeze to the screen.
 */
export function useColumnLayout<K extends string>(
  storageKey: string,
  columns: ColumnDef<K>[],
  options: { shown?: (key: K) => boolean; leading?: number[]; trailing?: number; fixed?: boolean } = {},
) {
  const { shown = () => true, leading = [], trailing, fixed: fixedFromStart = false } = options;
  const store = storeFor(storageKey);
  const raw = useSyncExternalStore(store.subscribe, store.read, () => "");
  // Columns are declared inline by callers; their keys are what matter.
  const signature = columns.map((c) => c.key).join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => parseLayout(raw, columns), [raw, signature]);
  const breakpoints = useBreakpoints();

  const tableRef = useRef<HTMLTableElement>(null);
  /** Set while a column edge is dragged, so the header does not start moving too. */
  const resizingRef = useRef(false);
  const [liveWidth, setLiveWidth] = useState<{ column: K; width: number } | null>(null);
  const [dragging, setDragging] = useState<K | null>(null);
  const [dropAt, setDropAt] = useState<{ column: K; side: "before" | "after" } | null>(null);

  const byKey = new Map(columns.map((column) => [column.key, column]));
  const fill = columns.find((column) => column.fill)?.key;

  /** The data columns this render shows, in order. */
  const order = [
    ...columns.filter((column) => column.pinned).map((column) => column.key),
    ...layout.order,
  ].filter((key) => shown(key));
  /** Of those, the ones the window is wide enough for. */
  const onScreen = order.filter((key) => {
    const from = byKey.get(key)?.from;
    return !from || breakpoints.split(",").includes(from);
  });

  const widthOf = (key: K): number | undefined =>
    liveWidth?.column === key
      ? liveWidth.width
      : (layout.widths[key] ?? (key === fill ? undefined : byKey.get(key)?.width));

  const sized = Object.keys(layout.widths).length > 0;
  const fixed = fixedFromStart || sized || liveWidth !== null;

  // One column takes up the room the others leave: the fill column until
  // someone sizes it, then the trailing column if there is one. With neither,
  // the table is as wide as its columns.
  const fillWidth = fill === undefined ? undefined : widthOf(fill);
  const absorber: "fill" | "trailing" | null =
    fill !== undefined && fillWidth === undefined ? "fill" : trailing !== undefined ? "trailing" : null;
  const total =
    leading.reduce((sum, width) => sum + width, 0) +
    onScreen.reduce((sum, key) => sum + (widthOf(key) ?? 0), 0) +
    (trailing !== undefined && absorber !== "trailing" ? trailing : 0);
  const tableWidth =
    absorber === "fill"
      ? `max(100%, ${total + FILL_MIN}px)`
      : absorber === "trailing"
        ? `max(100%, ${total + TRAILING_MIN}px)`
        : `${total}px`;

  function write(next: Layout<K>) {
    const isDefault =
      next.order.every((key, index) => key === parseLayout("", columns).order[index]) &&
      Object.keys(next.widths).length === 0;
    store.write(isDefault ? "" : JSON.stringify(next));
  }
  /** Read afresh: a drag may have saved widths since this render. */
  const current = () => parseLayout(store.read(), columns);

  function setWidths(widths: Partial<Record<K, number>>) {
    const now = current();
    const next = { ...now.widths };
    for (const [key, width] of Object.entries(widths) as [K, number][]) {
      next[key] = clamp(byKey.get(key), width);
    }
    write({ ...now, widths: next });
  }

  function move(column: K, target: K, side: "before" | "after") {
    if (column === target) return;
    const now = current();
    const next = now.order.filter((key) => key !== column);
    next.splice(next.indexOf(target) + (side === "after" ? 1 : 0), 0, column);
    write({ ...now, order: next });
  }

  /**
   * The first time a column is sized, the others keep the widths they have on
   * screen, so nothing jumps when the table switches to set widths.
   */
  function keepWidthsOnScreen() {
    if (sized || fixedFromStart || !tableRef.current) return;
    const widths: Partial<Record<K, number>> = {};
    for (const th of tableRef.current.querySelectorAll<HTMLElement>("thead th[data-col]")) {
      const key = th.dataset.col as K;
      if (key !== fill && th.offsetParent !== null) widths[key] = th.getBoundingClientRect().width;
    }
    setWidths(widths);
  }

  function startResize(column: K, event: ReactPointerEvent<HTMLElement>) {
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
      width = clamp(byKey.get(column), startWidth + move.clientX - startX);
      setLiveWidth({ column, width });
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onEnd);
      handle.removeEventListener("pointercancel", onEnd);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      resizingRef.current = false;
      if (width !== null) setWidths({ [column]: width } as Partial<Record<K, number>>);
      setLiveWidth(null);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onEnd);
    handle.addEventListener("pointercancel", onEnd);
  }

  /** As wide as the column's widest cell on one line, as Excel does. */
  function autoFit(column: K) {
    const table = tableRef.current;
    const box = table?.parentElement;
    if (!table || !box) return;

    let widest = 0;
    for (const cell of table.querySelectorAll<HTMLElement>(`[data-col="${column}"]`)) {
      // A copy of the cell's content, laid out without a width limit.
      const probe = document.createElement("div");
      probe.className = cell.className;
      probe.style.cssText =
        "position:absolute;left:0;top:0;display:block;visibility:hidden;width:max-content;white-space:nowrap;overflow:visible";
      for (const child of cell.childNodes) {
        if (child instanceof HTMLElement && ("resizeHandle" in child.dataset || "dropMarker" in child.dataset)) {
          continue;
        }
        probe.append(child.cloneNode(true));
      }
      box.append(probe);
      widest = Math.max(widest, probe.getBoundingClientRect().width);
      probe.remove();
    }
    if (widest > 0) {
      keepWidthsOnScreen();
      setWidths({ [column]: Math.ceil(widest) + 2 } as Partial<Record<K, number>>);
    }
  }

  function dragProps(column: K) {
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        if (resizingRef.current) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        // Firefox starts no drag without data.
        event.dataTransfer.setData("text/plain", byKey.get(column)?.label ?? column);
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
        if (dragging && dropAt) move(dragging, dropAt.column, dropAt.side);
        setDragging(null);
        setDropAt(null);
      },
      onDragEnd: () => {
        setDragging(null);
        setDropAt(null);
      },
    };
  }

  /**
   * The header cell of a data column: draggable, with its resize edge. A
   * render function, not a component: a component made here would be a new
   * type each render, remounting the header and cancelling a drag under way.
   */
  function head(column: K, children: ReactNode, className?: string) {
    const def = byKey.get(column);
    const movable = !def?.pinned;
    const marker = movable && dragging && dragging !== column && dropAt?.column === column ? dropAt.side : null;
    return (
      <TableHead
        key={column}
        data-col={column}
        className={cn(
          "relative overflow-hidden",
          movable && "cursor-grab active:cursor-grabbing",
          dragging === column && "opacity-50",
          className,
        )}
        {...(movable ? dragProps(column) : {})}
      >
        {children}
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

  return {
    /** The data columns to render, in order (hidden ones left out). */
    order,
    /** Spread on <Table>. */
    tableProps: {
      ref: tableRef,
      className: fixed ? "table-fixed" : undefined,
      style: fixed ? { width: tableWidth } : undefined,
    },
    /** First child of <Table>: one <col> per column, leading and trailing included. */
    colgroup: (
      <colgroup>
        {leading.map((width, index) => (
          <col key={`leading-${index}`} style={{ width }} />
        ))}
        {order.map((key) => {
          const from = byKey.get(key)?.from;
          return <col key={key} className={from ? COL_CLASS[from] : undefined} style={{ width: widthOf(key) }} />;
        })}
        {trailing !== undefined && (
          <col style={{ width: absorber === "trailing" ? undefined : trailing }} />
        )}
      </colgroup>
    ),
    /** On the header row, so its column edges show on hover. */
    headRowClassName: "group/head",
    head,
    /** Spread on a data column's body cell; pass the cell's own classes. */
    cell: (column: K, className?: string) => ({
      "data-col": column,
      className: cn("overflow-hidden", className),
    }),
    /** Anything differs from the default order and widths. */
    customized: raw !== "",
    /** Back to the default order and widths. */
    reset: () => store.write(""),
  };
}

/** Back to a table's default column order and widths; shown only once they changed. */
export function ResetColumnsButton({
  layout,
  className,
}: {
  layout: { customized: boolean; reset: () => void };
  className?: string;
}) {
  if (!layout.customized) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("h-8 text-muted-foreground", className)}
      onClick={layout.reset}
      title="Back to the default column order and widths"
    >
      <RotateCcw className="mr-1.5 size-3.5" />
      Reset columns
    </Button>
  );
}
