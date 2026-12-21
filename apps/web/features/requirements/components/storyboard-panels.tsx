"use client";

import Link from "next/link";
import { ArrowLeft, ArrowRight, LayoutTemplate, MessageSquare, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/shared/status-badge";
import { cn } from "@/lib/utils";
import type { StoryboardDto, StoryboardItemDto } from "@wetestcase/dto";
import { itemState } from "@/utils/storyboard-view";
import { CaseTotals, ChangeTag, StateIcon } from "./storyboard-parts";

/** The storyboard's side panel: a screen and its ways in and out, or a feature. */

type Screen = StoryboardDto["screens"][number];

function PanelShell({
  eyebrow,
  title,
  extra,
  onBack,
  onClose,
  children,
}: {
  eyebrow: React.ReactNode;
  title: string;
  extra?: React.ReactNode;
  onBack?: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-full max-w-sm flex-col border-l bg-background shadow-lg sm:static sm:shadow-none">
      <div className="flex items-start gap-2 border-b px-4 py-3">
        {onBack && (
          <Button size="icon" variant="ghost" className="-ml-2 size-8 shrink-0" aria-label="Back to the screen" onClick={onBack}>
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">{eyebrow}</p>
          <p className="mt-0.5 font-semibold">{title}</p>
          {extra}
        </div>
        <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label="Close details" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-3 text-sm">{children}</div>
    </aside>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{children}</h3>;
}

/** A screen: how users get here, where they go next, and what they do here. */
export function ScreenPanel({
  board,
  screen,
  items,
  onOpenScreen,
  onOpenItem,
  onClose,
}: {
  board: StoryboardDto;
  screen: Screen;
  items: Map<string, StoryboardItemDto>;
  onOpenScreen: (key: string) => void;
  onOpenItem: (id: string) => void;
  onClose: () => void;
}) {
  const names = new Map(board.screens.map((s) => [s.key, s.name]));
  const features = screen.itemIds.map((id) => items.get(id)).filter((item): item is StoryboardItemDto => !!item);
  const incoming = board.edges.filter((edge) => edge.to === screen.key);
  const outgoing = board.edges.filter((edge) => edge.from === screen.key);
  const Icon = screen.overlay ? MessageSquare : LayoutTemplate;

  const ways = (edges: typeof incoming, direction: "in" | "out") =>
    edges.length === 0 ? (
      <p className="text-muted-foreground">
        {direction === "in" ? "Nothing leads here: it is where the flow starts." : "Nothing leads on from here: the flow ends here."}
      </p>
    ) : (
      <ul className="space-y-1">
        {edges.map((edge) => {
          const other = direction === "in" ? edge.from : edge.to;
          return (
            <li key={`${edge.from}-${edge.to}`}>
              <button
                type="button"
                className="flex w-full items-start gap-2 rounded px-1.5 py-1.5 text-left hover:bg-muted"
                onClick={() => onOpenScreen(other)}
              >
                {direction === "in" ? (
                  <ArrowLeft className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                ) : (
                  <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{names.get(other) ?? other}</span>
                  {edge.labels.length > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {edge.kind === "flow" ? "After " : "When they "}
                      {edge.labels.join("; ")}
                    </span>
                  )}
                </span>
                <span
                  className={cn(
                    "mt-0.5 shrink-0 rounded px-1 text-[10px] uppercase tracking-wide",
                    edge.kind === "flow" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                  )}
                >
                  {edge.kind === "flow" ? "steps" : "path"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );

  return (
    <PanelShell
      eyebrow={
        <span className="flex items-center gap-1.5">
          <Icon className="size-3.5" aria-hidden />
          {screen.overlay ? "Dialog, panel or message" : "Screen"}
        </span>
      }
      title={screen.name}
      extra={
        features.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
            <CaseTotals items={features} />
          </p>
        )
      }
      onClose={onClose}
    >
      <section>
        <Heading>How users get here ({incoming.length})</Heading>
        {ways(incoming, "in")}
      </section>
      <section>
        <Heading>Where they go next ({outgoing.length})</Heading>
        {ways(outgoing, "out")}
      </section>
      <section>
        <Heading>Features on this screen ({features.length})</Heading>
        {features.length === 0 ? (
          <p className="text-muted-foreground">None: users only pass through it on the way.</p>
        ) : (
          <ul className="space-y-0.5">
            {features.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded px-1.5 py-1.5 text-left hover:bg-muted"
                  onClick={() => onOpenItem(item.id)}
                >
                  <StateIcon state={itemState(item)} className="size-3.5" />
                  <span className="font-mono text-xs text-muted-foreground">{item.id}</span>
                  <span className={cn("min-w-0 flex-1 truncate", /^sub/i.test(item.level) && "text-muted-foreground")}>
                    {item.name}
                  </span>
                  <ChangeTag change={item.change} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PanelShell>
  );
}

export function ItemPanel({
  projectId,
  item,
  screenName,
  onBack,
  onClose,
}: {
  projectId: string;
  item: StoryboardItemDto;
  /** The screen it is done on, to go back to. */
  screenName: string | null;
  onBack?: () => void;
  onClose: () => void;
}) {
  const fields: [string, string][] = [
    ["Navigation Path", item.navigationPath],
    ["Steps", item.steps],
    ["Next Screen", item.nextScreen],
    ["Business Rules", item.rules],
    ["User Role", item.role],
    ["Priority", item.priority],
    ["Open Questions", item.questions],
  ];
  return (
    <PanelShell
      eyebrow={
        <span className="font-mono">
          {item.id} · {item.level}
          {item.module && ` · ${item.module}`}
        </span>
      }
      title={item.name}
      extra={
        (item.change || screenName) && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <ChangeTag change={item.change} />
            {screenName && <span>on {screenName}</span>}
          </div>
        )
      }
      onBack={onBack}
      onClose={onClose}
    >
      <section>
        <Heading>Test cases ({item.testCases.length})</Heading>
        {item.testCases.length === 0 ? (
          <p className="text-muted-foreground">
            {item.requirementId
              ? "None yet: generate them from this requirement under Requirements."
              : "Not read as a requirement yet: use Read requirements on the document."}
          </p>
        ) : (
          <ul className="space-y-1">
            {item.testCases.map((tc) => (
              <li key={tc.id}>
                <Link
                  href={`/projects/${projectId}/test-cases/${tc.id}`}
                  className="flex items-center gap-2 rounded px-1 py-1 hover:bg-muted"
                >
                  <StatusBadge status={tc.status} label={tc.tcId} className="font-mono" />
                  <span className="min-w-0 flex-1 truncate">{tc.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {fields
        .filter(([, value]) => value)
        .map(([label, value]) => (
          <section key={label}>
            <Heading>{label}</Heading>
            <p className="preserve-lines">{value}</p>
          </section>
        ))}
    </PanelShell>
  );
}
