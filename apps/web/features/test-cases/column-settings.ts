"use client";

import { useMemo, useSyncExternalStore } from "react";

/**
 * How the test case list lays out its columns: which optional ones show, in
 * what order, and how wide. TC ID and Test Case always show: they are what a
 * row is. The layout is kept in this browser, for every project, so the list
 * looks the same wherever it is opened.
 */
export const OPTIONAL_COLUMNS = [
  { key: "module", label: "Module" },
  { key: "testType", label: "Test Type" },
  { key: "priority", label: "Priority" },
  { key: "platform", label: "Platform" },
  { key: "status", label: "Status" },
  { key: "updatedAt", label: "Last Updated" },
  { key: "createdBy", label: "Created By" },
  { key: "createdAt", label: "Created Date" },
] as const;

export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number]["key"];

/**
 * The columns that can be dragged to a new place, in their default order.
 * TC ID stays first, so a row is always found by its ID on the left.
 */
export const MOVABLE_COLUMNS = [
  "module",
  "title",
  "testType",
  "priority",
  "platform",
  "status",
  "updatedAt",
  "createdBy",
  "createdAt",
] as const;

export type MovableColumn = (typeof MOVABLE_COLUMNS)[number];
export type SizableColumn = MovableColumn | "tcId";

/**
 * Default widths in pixels. Test Case has none: it takes the room the others
 * leave, until someone sizes it themselves.
 */
export const DEFAULT_WIDTHS: Record<Exclude<SizableColumn, "title">, number> = {
  tcId: 130,
  module: 140,
  testType: 110,
  priority: 100,
  platform: 100,
  status: 210,
  updatedAt: 140,
  createdBy: 140,
  createdAt: 120,
};

const MIN_WIDTHS: Partial<Record<SizableColumn, number>> = { tcId: 80, title: 160 };
const MAX_WIDTH = 800;

/** Keeps a width between the column's minimum and the overall maximum. */
export function clampWidth(column: SizableColumn, width: number): number {
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTHS[column] ?? 60, width)));
}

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
        // Private mode or storage full: the choice lasts until the page reloads.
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

/** Hidden columns: a comma-separated list ("" when none). */
const hiddenStore = storedString("wtc:test-case-columns");
/** Order and widths, as JSON ("" when the defaults). */
const layoutStore = storedString("wtc:test-case-layout");

type Layout = { order: MovableColumn[]; widths: Partial<Record<SizableColumn, number>> };

const MOVABLE = new Set<string>(MOVABLE_COLUMNS);
const SIZABLE = new Set<string>([...MOVABLE_COLUMNS, "tcId"]);

function parseLayout(raw: string): Layout {
  let stored: { order?: unknown; widths?: unknown } = {};
  try {
    if (raw) stored = JSON.parse(raw);
  } catch {
    // Unreadable: the defaults.
  }

  const order: MovableColumn[] = [];
  if (Array.isArray(stored.order)) {
    for (const key of stored.order) {
      if (MOVABLE.has(key) && !order.includes(key)) order.push(key);
    }
  }
  // Columns added since the order was saved go where they would by default.
  for (const [index, key] of MOVABLE_COLUMNS.entries()) {
    if (order.includes(key)) continue;
    const before = MOVABLE_COLUMNS.slice(0, index).reverse().find((other) => order.includes(other));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, key);
  }

  const widths: Layout["widths"] = {};
  if (stored.widths && typeof stored.widths === "object") {
    for (const [key, value] of Object.entries(stored.widths)) {
      if (SIZABLE.has(key) && typeof value === "number" && Number.isFinite(value)) {
        widths[key as SizableColumn] = clampWidth(key as SizableColumn, value);
      }
    }
  }
  return { order, widths };
}

function writeLayout(layout: Layout) {
  const isDefault =
    layout.order.every((key, index) => key === MOVABLE_COLUMNS[index]) &&
    Object.keys(layout.widths).length === 0;
  layoutStore.write(isDefault ? "" : JSON.stringify(layout));
}

/** The column layout, and ways to change it. Every column shows at its default on the server render. */
export function useColumnSettings() {
  const storedHidden = useSyncExternalStore(hiddenStore.subscribe, hiddenStore.read, () => "");
  const storedLayout = useSyncExternalStore(layoutStore.subscribe, layoutStore.read, () => "");

  const known = new Set<string>(OPTIONAL_COLUMNS.map((column) => column.key));
  const hidden = storedHidden.split(",").filter((key): key is OptionalColumn => known.has(key));
  const layout = useMemo(() => parseLayout(storedLayout), [storedLayout]);

  const writeHidden = (next: OptionalColumn[]) => hiddenStore.write(next.join(","));

  return {
    isShown: (column: OptionalColumn) => !hidden.includes(column),
    hiddenCount: hidden.length,
    setShown: (column: OptionalColumn, shown: boolean) =>
      writeHidden(shown ? hidden.filter((key) => key !== column) : [...new Set([...hidden, column])]),
    showAll: () => writeHidden([]),

    /** Every movable column, shown or not, in the order the list puts them. */
    order: layout.order,
    /** Puts a column just before or after another. */
    move: (column: MovableColumn, target: MovableColumn, side: "before" | "after") => {
      if (column === target) return;
      // Read afresh: a drag may have saved widths since this render.
      const current = parseLayout(layoutStore.read());
      const order = current.order.filter((key) => key !== column);
      order.splice(order.indexOf(target) + (side === "after" ? 1 : 0), 0, column);
      writeLayout({ ...current, order });
    },

    /**
     * Someone has sized a column. Until then the list keeps the browser's own
     * layout, which squeezes the columns to fit the screen.
     */
    sized: Object.keys(layout.widths).length > 0,
    /** The width someone gave the column, else its default (none for Test Case). */
    widthOf: (column: SizableColumn): number | undefined =>
      layout.widths[column] ?? (column === "title" ? undefined : DEFAULT_WIDTHS[column]),
    setWidths: (widths: Partial<Record<SizableColumn, number>>) => {
      const current = parseLayout(layoutStore.read());
      const next = { ...current.widths };
      for (const [column, width] of Object.entries(widths)) {
        next[column as SizableColumn] = clampWidth(column as SizableColumn, width);
      }
      writeLayout({ ...current, widths: next });
    },

    /** Anything differs from how the list first looks. */
    customized: hidden.length > 0 || storedLayout !== "",
    /** Back to the default columns, order and widths. */
    reset: () => {
      writeHidden([]);
      layoutStore.write("");
    },
  };
}
