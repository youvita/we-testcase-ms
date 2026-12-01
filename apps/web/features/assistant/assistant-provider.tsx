"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Bot, Sparkles } from "lucide-react";
import type { AssistantRef } from "@wetestcase/dto";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import { AssistantPanel } from "./assistant-panel";
import { PagePicker } from "./page-picker";

/**
 * Ask AI, on every page: a floating robot button at the bottom right opens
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

/** Ask AI, floating at the bottom right of every page. Hidden while the panel is open. */
function FloatingAssistantButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label="Ask AI"
          data-tour="ask-ai"
          className="group fixed bottom-5 right-5 z-40 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg ring-4 ring-background transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-primary/40 sm:bottom-6 sm:right-6"
        >
          <Bot className="size-7" />
          <span className="absolute -right-0.5 -top-0.5 flex size-5 items-center justify-center rounded-full bg-background text-primary shadow">
            <Sparkles className="size-3" />
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">Ask AI — about this page, or to do things for you</TooltipContent>
    </Tooltip>
  );
}
