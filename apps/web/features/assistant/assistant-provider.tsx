"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Bot, Sparkles } from "lucide-react";
import type { AssistantRef } from "@wetestcase/dto";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { AssistantPanel } from "./assistant-panel";
import { PagePicker } from "./page-picker";

/**
 * Ask AI, on every page: a floating robot button (bottom right, draggable) opens
 * one panel; while it is open, boxes on the page can be picked to ask about.
 */
type AssistantContextValue = {
  open: () => void;
  /** Ask about something picked on the page: it goes in as a chip, as in WePlanner. */
  ask: (ref: AssistantRef) => void;
};

const AssistantContext = createContext<AssistantContextValue | null>(null);

export function useAssistant() {
  const value = useContext(AssistantContext);
  if (!value) throw new Error("useAssistant needs the AssistantProvider (app layout)");
  return value;
}

export function AssistantProvider({
  user,
  children,
}: {
  user: { id: string; name: string; role: string };
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [selection, setSelection] = useState<AssistantRef[]>([]);
  // Picking on the page: on whenever the panel opens, as in WePlanner.
  const [picking, setPicking] = useState(true);
  const setOpen = useCallback((next: boolean) => {
    setIsOpen(next);
    if (next) setPicking(true);
  }, []);
  const open = useCallback(() => setOpen(true), [setOpen]);
  const add = useCallback((ref: AssistantRef) => {
    // The same thing picked again is not added twice; at most three.
    setSelection((current) => [...current.filter((item) => item.label !== ref.label), ref].slice(-3));
  }, []);
  const ask = useCallback(
    (ref: AssistantRef) => {
      add(ref);
      setOpen(true);
    },
    [add, setOpen],
  );
  const stopPicking = useCallback(() => setPicking(false), []);
  const value = useMemo(() => ({ open, ask }), [open, ask]);
  return (
    <AssistantContext.Provider value={value}>
      {children}
      <AssistantPanel
        userId={user.id}
        open={isOpen}
        onOpenChange={setOpen}
        selection={selection}
        onSelectionChange={setSelection}
        picking={picking}
        onPickingChange={setPicking}
      />
      <PagePicker enabled={isOpen && picking} onPick={add} onStop={stopPicking} />
      {!isOpen && <FloatingAssistantButton onClick={open} />}
    </AssistantContext.Provider>
  );
}

/** Where the button was last dropped, kept per browser. */
const POSITION_KEY = "ask-ai-button-position";
/** The gap kept from the window's edges. */
const EDGE = 8;
/** How far the pointer moves before a press counts as a drag, not a click. */
const DRAG_THRESHOLD = 4;

/** Offsets from the window's bottom right, so the button stays put when it resizes. */
type Position = { right: number; bottom: number };

function clamp(position: Position, size: number): Position {
  const maxRight = Math.max(EDGE, window.innerWidth - size - EDGE);
  const maxBottom = Math.max(EDGE, window.innerHeight - size - EDGE);
  return {
    right: Math.min(Math.max(position.right, EDGE), maxRight),
    bottom: Math.min(Math.max(position.bottom, EDGE), maxBottom),
  };
}

function readPosition(): Position | null {
  try {
    const raw = localStorage.getItem(POSITION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Position>;
    if (typeof parsed.right !== "number" || typeof parsed.bottom !== "number") return null;
    return { right: parsed.right, bottom: parsed.bottom };
  } catch {
    return null;
  }
}

function savePosition(position: Position) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify(position));
  } catch {
    // Storage blocked: the button just goes back to the corner next time.
  }
}

/**
 * Ask AI, floating at the bottom right of every page until it is dragged
 * somewhere else; it then stays there. Hidden while the panel is open.
 */
function FloatingAssistantButton({ onClick }: { onClick: () => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // null: the default corner, from the classes below.
  const [position, setPosition] = useState<Position | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; start: Position; moved: boolean } | null>(null);
  // The click that ends a drag must not open the panel.
  const suppressClick = useRef(false);

  // Read after mount: the server has no storage, and the first paint must match it.
  useEffect(() => {
    const size = buttonRef.current?.offsetWidth ?? 56;
    const saved = readPosition();
    if (saved) setPosition(clamp(saved, size));
    const onResize = () => setPosition((current) => (current ? clamp(current, size) : current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    // A drag released off the button gets no click to clear this, so clear it here.
    suppressClick.current = false;
    const rect = event.currentTarget.getBoundingClientRect();
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      start: { right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom },
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      current.moved = true;
      setDragging(true);
    }
    setPosition(
      clamp(
        { right: current.start.right - dx, bottom: current.start.bottom - dy },
        event.currentTarget.offsetWidth,
      ),
    );
  }

  function onPointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!current?.moved) return;
    suppressClick.current = true;
    setDragging(false);
    setPosition((latest) => {
      if (latest) savePosition(latest);
      return latest;
    });
  }

  return (
    <Tooltip open={dragging ? false : undefined}>
      <TooltipTrigger asChild>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => {
            if (suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            onClick();
          }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          aria-label="Ask AI"
          data-tour="ask-ai"
          style={position ? { right: position.right, bottom: position.bottom } : undefined}
          className={cn(
            "group fixed z-40 flex size-14 touch-none select-none items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg ring-4 ring-background focus-visible:outline-none focus-visible:ring-primary/40",
            !position && "bottom-5 right-5 sm:bottom-6 sm:right-6",
            dragging ? "cursor-grabbing scale-105 shadow-xl" : "cursor-grab transition-transform hover:scale-105",
          )}
        >
          <Bot className="size-7" />
          <span className="absolute -right-0.5 -top-0.5 flex size-5 items-center justify-center rounded-full bg-background text-primary shadow">
            <Sparkles className="size-3" />
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">Ask AI — about this page, or to do things for you. Drag to move.</TooltipContent>
    </Tooltip>
  );
}
