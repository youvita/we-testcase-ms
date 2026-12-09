"use client";

import { useSyncExternalStore } from "react";

/**
 * Which optional columns the test case list shows. TC ID and Test Case are
 * always there: they are what a row is. The choice is kept in this browser,
 * for every project, so the list looks the same wherever it is opened.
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

const STORAGE_KEY = "wtc:test-case-columns";
const listeners = new Set<() => void>();

/** Hidden columns, as stored: a comma-separated list ("" when none). */
function readHidden(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeHidden(hidden: OptionalColumn[]) {
  try {
    if (hidden.length) window.localStorage.setItem(STORAGE_KEY, hidden.join(","));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private mode or storage full: the choice lasts until the page reloads.
  }
  for (const listener of listeners) listener();
}

/** The columns hidden, and a way to show or hide one. Every column shows on the server render. */
export function useColumnSettings() {
  const stored = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      // Another tab changing it.
      const onStorage = (event: StorageEvent) => event.key === STORAGE_KEY && listener();
      window.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", onStorage);
      };
    },
    readHidden,
    () => "",
  );
  const known = new Set<string>(OPTIONAL_COLUMNS.map((column) => column.key));
  const hidden = stored.split(",").filter((key): key is OptionalColumn => known.has(key));

  return {
    isShown: (column: OptionalColumn) => !hidden.includes(column),
    hiddenCount: hidden.length,
    setShown: (column: OptionalColumn, shown: boolean) =>
      writeHidden(shown ? hidden.filter((key) => key !== column) : [...new Set([...hidden, column])]),
    reset: () => writeHidden([]),
  };
}
