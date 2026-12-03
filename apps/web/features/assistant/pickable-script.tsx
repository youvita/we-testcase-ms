"use client";

import { useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import type { AssistantRef } from "@wetestcase/dto";

import { cn } from "@/lib/utils";

import { pickable } from "./page-picker";

/** A chip that appears on a box when it is pointed at: ask AI about this. */
export function AskChip({ onClick, label = "Ask AI", className }: { onClick: () => void; label?: string; className?: string }) {
  return (
    <button
      type="button"
      data-ai-pick-ignore
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-[11px] font-medium shadow-sm transition-opacity hover:bg-muted",
        className,
      )}
    >
      <Sparkles className="size-3" /> {label}
    </button>
  );
}

/**
 * The script: picked whole as a box while Ask AI is open, or by lines —
 * select them and an "Ask AI about lines …" chip appears.
 */
export function PickableScript({
  pick,
  onAskLines,
  children,
}: {
  pick: AssistantRef | null;
  onAskLines: ((lines: { from: number; to: number }) => void) | null;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null);
  if (!onAskLines) return <>{children}</>;

  const readSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !box.current) return setPicked(null);
    const lineOf = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement;
      const row = element?.closest<HTMLElement>("[data-line]");
      return row && box.current?.contains(row) ? Number(row.dataset.line) : null;
    };
    const a = lineOf(selection.anchorNode);
    const b = lineOf(selection.focusNode);
    setPicked(a && b ? { from: Math.min(a, b), to: Math.max(a, b) } : null);
  };

  return (
    <div ref={box} className="relative" onMouseUp={readSelection} onKeyUp={readSelection} {...pickable(pick)}>
      {children}
      {picked && (
        <div className="absolute right-2 top-3 z-10">
          <AskChip
            label={`Ask AI about line${picked.from === picked.to ? ` ${picked.from}` : `s ${picked.from}–${picked.to}`}`}
            className="border-primary/40"
            onClick={() => {
              onAskLines(picked);
              setPicked(null);
              window.getSelection()?.removeAllRanges();
            }}
          />
        </div>
      )}
    </div>
  );
}
