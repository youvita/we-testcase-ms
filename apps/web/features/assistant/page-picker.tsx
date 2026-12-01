"use client";

import { useEffect, useState } from "react";
import { MousePointerClick } from "lucide-react";
import type { AssistantRef } from "@wetestcase/dto";

/**
 * Picking things on the page for Ask AI, as in WePlanner: while the panel is
 * open, a box marked with `pickable(ref)` is outlined when pointed at, and a
 * click on it goes into the panel as a chip instead of doing what it would.
 *
 * `data-ai-pick-ignore` keeps a control inside a box clickable (the "Ask AI
 * about lines …" chip); a text selection inside a box is left alone, so lines
 * of a script can still be selected.
 */

/** Spread on a box to make it pickable. */
export const pickable = (ref: AssistantRef | null | undefined) =>
  ref ? { "data-ai-pick": JSON.stringify(ref) } : {};

function pickedBox(target: EventTarget | null): HTMLElement | null {
  const element = target instanceof Element ? target : null;
  if (!element || element.closest("[data-ai-panel],[data-ai-pick-ignore]")) return null;
  return element.closest<HTMLElement>("[data-ai-pick]");
}

function readRef(box: HTMLElement): AssistantRef | null {
  try {
    return JSON.parse(box.dataset.aiPick ?? "") as AssistantRef;
  } catch {
    return null;
  }
}

export function PagePicker({
  enabled,
  onPick,
  onStop,
}: {
  enabled: boolean;
  onPick: (ref: AssistantRef) => void;
  /** Esc: stop picking, use the page as usual. */
  onStop: () => void;
}) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!enabled) {
      setBox(null);
      return;
    }
    const root = document.documentElement;
    root.dataset.aiPicking = "";
    const onMove = (event: MouseEvent) => setBox(pickedBox(event.target));
    const onClick = (event: MouseEvent) => {
      const found = pickedBox(event.target);
      if (!found) return;
      // Lines being selected in a script: that is its own way of picking.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && found.contains(selection.anchorNode)) return;
      event.preventDefault();
      event.stopPropagation();
      const ref = readRef(found);
      if (ref) onPick(ref);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onStop();
    };
    // Capture, ahead of the page's own handlers: the click is the pick.
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey);
    return () => {
      delete root.dataset.aiPicking;
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [enabled, onPick, onStop]);

  // Follow the box as the page scrolls or changes.
  useEffect(() => {
    if (!box) {
      setRect(null);
      return;
    }
    let frame = 0;
    const follow = () => {
      setRect(box.isConnected ? box.getBoundingClientRect() : null);
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [box]);

  if (!enabled || !box || !rect) return null;
  const label = readRef(box)?.label.replace(/^[^·]*·\s*/, "") ?? "this";
  return (
    <>
      <style>{"[data-ai-picking] [data-ai-pick] { cursor: copy; }"}</style>
      <div
        aria-hidden
        className="pointer-events-none fixed z-[60] rounded-lg border-2 border-primary bg-primary/5 shadow-[0_0_0_4px_hsl(var(--primary)/0.15)] transition-all duration-75"
        style={{ left: rect.left - 3, top: rect.top - 3, width: rect.width + 6, height: rect.height + 6 }}
      >
        <span className="absolute -top-3 left-3 flex items-center gap-1 whitespace-nowrap rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground shadow">
          <MousePointerClick className="size-3" /> Click to ask AI · {label}
        </span>
      </div>
    </>
  );
}
