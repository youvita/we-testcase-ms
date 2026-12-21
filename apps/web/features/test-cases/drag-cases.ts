"use client";

/** The drag payload's type: test case ids, as JSON. */
export const CASES_DRAG_TYPE = "application/x-wtc-cases";

/** Fired after cases were moved by dropping them on a folder. */
export const CASES_MOVED_EVENT = "wtc:cases-moved";

/**
 * Starts dragging test cases: the selection when the row is part of it, else
 * the row alone, shown as a small "3 test cases" label rather than the row.
 */
export function startDraggingCases(event: React.DragEvent, ids: string[]) {
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData(CASES_DRAG_TYPE, JSON.stringify(ids));
  const label = document.createElement("div");
  label.textContent = `${ids.length} test case${ids.length === 1 ? "" : "s"}`;
  label.style.cssText =
    "position:fixed;top:-100px;left:0;padding:4px 10px;border-radius:6px;font:500 13px system-ui;background:#1e293b;color:#fff";
  document.body.appendChild(label);
  event.dataTransfer.setDragImage(label, 10, 10);
  setTimeout(() => label.remove(), 0);
}

/** The ids a drop carries, or null when it is not test cases. */
export function droppedCases(event: React.DragEvent): string[] | null {
  const raw = event.dataTransfer.getData(CASES_DRAG_TYPE);
  if (!raw) return null;
  try {
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids) && ids.every((id) => typeof id === "string")
      ? ids
      : null;
  } catch {
    return null;
  }
}

export const isDraggingCases = (event: React.DragEvent) =>
  event.dataTransfer.types.includes(CASES_DRAG_TYPE);
