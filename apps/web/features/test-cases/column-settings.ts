"use client";

import { useSyncExternalStore } from "react";

/**
 * Which optional columns the test case list shows. TC ID and Test Case always
 * show: they are what a row is. The choice is kept in this browser, for every
 * project, so the list looks the same wherever it is opened. Their order and
 * widths are the shared column layout's (components/shared/column-layout).
 */
export const OPTIONAL_COLUMNS = [
  { key: "module", label: "Module" },
  { key: "polarity", label: "Pos / Neg" },
  { key: "testType", label: "Test Type" },
  { key: "priority", label: "Priority" },
  { key: "platform", label: "Platform" },
  { key: "status", label: "Status" },
  { key: "updatedAt", label: "Last Updated" },
  { key: "createdBy", label: "Created By" },
  { key: "createdAt", label: "Created Date" },
] as const;

export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number]["key"];

/** A string kept in localStorage that components can subscribe to. */
export function storedString(key: string) {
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

/** Which optional columns show, and ways to change that. Every column shows on the server render. */
export function useColumnSettings() {
  const storedHidden = useSyncExternalStore(hiddenStore.subscribe, hiddenStore.read, () => "");

  const known = new Set<string>(OPTIONAL_COLUMNS.map((column) => column.key));
  const hidden = storedHidden.split(",").filter((key): key is OptionalColumn => known.has(key));

  const writeHidden = (next: OptionalColumn[]) => hiddenStore.write(next.join(","));

  return {
    isShown: (column: OptionalColumn) => !hidden.includes(column),
    hiddenCount: hidden.length,
    setShown: (column: OptionalColumn, shown: boolean) =>
      writeHidden(shown ? hidden.filter((key) => key !== column) : [...new Set([...hidden, column])]),
    showAll: () => writeHidden([]),
  };
}
