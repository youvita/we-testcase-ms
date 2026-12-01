"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ExecutionStatus } from "@prisma/client";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleSlash,
  LayoutTemplate,
  Loader2,
  Maximize,
  MessageSquare,
  Minus,
  Plus,
  X,
  XCircle,
} from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/shared/status-badge";
import { cn } from "@/lib/utils";
import type { StoryboardDto, StoryboardItemDto } from "@wetestcase/dto";
import { api, errorMessage } from "@/utils/api-client";
import { layoutStoryboard, type Placed } from "@/utils/storyboard";

/**
 * An IA document as a storyboard: a card per screen, the features done there
 * with how their test cases went, and arrows for where the user goes next —
 * read like a CI pipeline graph. Drag to move around; Ctrl/⌘ + scroll or the
 * buttons to zoom.
 */

type ItemState = ExecutionStatus | "NONE";

/** How an item's test cases went: the worst of them, or none yet. */
function itemState(item: StoryboardItemDto): ItemState {
  const statuses = item.testCases.map((tc) => tc.status);
  if (!statuses.length) return "NONE";
  if (statuses.includes("FAILED")) return "FAILED";
  if (statuses.includes("BLOCKED")) return "BLOCKED";
  if (statuses.every((status) => status === "PASSED")) return "PASSED";
  return "NOT_RUN";
}

const WORST: ItemState[] = ["FAILED", "BLOCKED", "NOT_RUN", "PASSED", "NONE"];

const STATE_ICON: Record<ItemState, { icon: typeof Circle; className: string; label: string }> = {
  PASSED: { icon: CheckCircle2, className: "text-status-passed", label: "All test cases passed" },
  FAILED: { icon: XCircle, className: "text-status-failed", label: "A test case failed" },
  BLOCKED: { icon: CircleSlash, className: "text-status-blocked", label: "A test case is blocked" },
  NOT_RUN: { icon: CircleDashed, className: "text-muted-foreground", label: "Not run yet" },
  NONE: { icon: Circle, className: "text-muted-foreground/40", label: "No test cases yet" },
};

function StateIcon({ state, className }: { state: ItemState; className?: string }) {
  const { icon: Icon, className: tone, label } = STATE_ICON[state];
  return <Icon className={cn("size-4 shrink-0", tone, className)} aria-label={label} />;
}

const CHANGE_STYLES: Record<string, string> = {
  new: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  updated: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  removed: "border-border bg-muted text-muted-foreground",
  "bug fix": "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

function ChangeTag({ change }: { change: string }) {
  if (!change) return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded border px-1 py-px text-[10px] font-medium uppercase leading-none tracking-wide",
        CHANGE_STYLES[change.toLowerCase()] ?? "border-border text-muted-foreground",
      )}
    >
      {change}
    </span>
  );
}

const PAD = 48;
const MIN_SCALE = 0.25;
const MAX_SCALE = 2;
const FIT_MIN_SCALE = 0.8;
/** The arrows leave and arrive at the card's title row, as in a pipeline graph. */
const PORT_Y = 22;

export function StoryboardDialog({
  projectId,
  docId,
  onClose,
}: {
  projectId: string;
  docId: string | null;
  onClose: () => void;
}) {
  const [board, setBoard] = useState<StoryboardDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!docId) return;
    let live = true;
    setBoard(null);
    setError(null);
    api
      .get<StoryboardDto>(`/api/requirement-docs/${docId}/storyboard`)
      .then((data) => live && setBoard(data))
      .catch((failure) => live && setError(errorMessage(failure)));
    return () => {
      live = false;
    };
  }, [docId]);

  return (
    <Dialog open={docId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[100dvh] max-w-none flex-col gap-0 p-0 sm:h-[92vh] sm:w-[96vw] sm:max-w-[96vw]">
        <div className="border-b px-5 py-4 pr-12">
          <DialogTitle className="flex flex-wrap items-center gap-2">
            Storyboard
            {board && (
              <span className="font-normal text-muted-foreground">
                · {board.title}
                {board.version > 1 && ` v${board.version}`}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="mt-1">
            Each card is a screen with the features done on it. Arrows show where the user goes next, as written in
            the IA sheet&apos;s Navigation Path and Next Screen.
          </DialogDescription>
          {board && <Summary board={board} />}
        </div>
        {error ? (
          <div className="p-5">
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        ) : !board ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" /> Drawing the storyboard…
          </div>
        ) : board.screens.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">
            No screens yet: fill in Navigation Path and Next Screen on the IA sheet, then upload it as a new version.
          </p>
        ) : (
          <Board projectId={projectId} board={board} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Summary({ board }: { board: StoryboardDto }) {
  const counts = { PASSED: 0, FAILED: 0, BLOCKED: 0, NOT_RUN: 0 } as Record<ExecutionStatus, number>;
  const seen = new Set<string>();
  for (const item of board.items) {
    for (const tc of item.testCases) {
      if (seen.has(tc.id)) continue;
      seen.add(tc.id);
      counts[tc.status] += 1;
    }
  }
  const features = board.items.filter((item) => !/^module$/i.test(item.level)).length;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span>
        {board.screens.length} screen{board.screens.length === 1 ? "" : "s"} · {features} feature
        {features === 1 ? "" : "s"} · {seen.size} test case{seen.size === 1 ? "" : "s"}
      </span>
      {seen.size > 0 && (
        <span className="flex items-center gap-3">
          <span className="text-status-passed">{counts.PASSED} passed</span>
          <span className="text-status-failed">{counts.FAILED} failed</span>
          <span className="text-status-blocked">{counts.BLOCKED} blocked</span>
          <span>{counts.NOT_RUN} not run</span>
        </span>
      )}
      <span className="flex items-center gap-3">
        <span className="flex items-center gap-1.5">
          <svg width="22" height="6" aria-hidden>
            <line x1="0" y1="3" x2="22" y2="3" className="stroke-primary/70" strokeWidth="2" />
          </svg>
          where the steps lead
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="22" height="6" aria-hidden>
            <line x1="0" y1="3" x2="22" y2="3" className="stroke-muted-foreground/60" strokeWidth="1.5" strokeDasharray="4 3" />
          </svg>
          navigation path
        </span>
      </span>
    </div>
  );
}

function Board({ projectId, board }: { projectId: string; board: StoryboardDto }) {
  const layout = useMemo(() => layoutStoryboard(board), [board]);
  const items = useMemo(() => new Map(board.items.map((item) => [item.id, item])), [board]);
  const viewport = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ scale: 1, x: PAD, y: PAD });
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);

  const width = layout.width + PAD * 2;
  const height = layout.height + PAD * 2 + 26 * layout.back.size + 24;

  const fit = useCallback(() => {
    const box = viewport.current?.getBoundingClientRect();
    if (!box) return;
    // Shrunk only as far as it stays readable; a longer flow starts at its
    // first screen and scrolls sideways, as a pipeline graph does.
    const scale = Math.min(1, Math.max(FIT_MIN_SCALE, Math.min(box.width / width, box.height / height)));
    setView({
      scale,
      x: Math.max((box.width - width * scale) / 2, 0) + PAD * scale,
      y: Math.max((box.height - height * scale) / 2, 0) + PAD * scale,
    });
  }, [width, height]);

  useEffect(() => fit(), [fit]);

  const zoomAt = useCallback((factor: number, at?: { x: number; y: number }) => {
    setView((current) => {
      const box = viewport.current?.getBoundingClientRect();
      const point = at ?? { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) / 2 };
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor));
      const ratio = scale / current.scale;
      return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
    });
  }, []);

  // Scroll moves around; Ctrl/⌘ + scroll (and a trackpad pinch) zooms.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const box = element.getBoundingClientRect();
        zoomAt(Math.exp(-event.deltaY * 0.01), { x: event.clientX - box.left, y: event.clientY - box.top });
      } else {
        setView((current) => ({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY }));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const selectedItem = selected ? (items.get(selected) ?? null) : null;
  const focus =
    hovered ?? (selectedItem ? board.screens.find((screen) => screen.itemIds.includes(selectedItem.id))?.key : null);

  return (
    <div className="relative flex min-h-0 flex-1">
      <div
        ref={viewport}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-muted/40 active:cursor-grabbing"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest("button,a")) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: view.x, y: view.y, startX: event.clientX, startY: event.clientY };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start) return;
          setView((current) => ({
            ...current,
            x: start.x + event.clientX - start.startX,
            y: start.y + event.clientY - start.startY,
          }));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        >
          <Edges board={board} placed={layout.placed} back={layout.back} focus={focus ?? null} />
          {board.screens.map((screen) => {
            const card = layout.placed.get(screen.key)!;
            return (
              <ScreenCard
                key={screen.key}
                card={card}
                name={screen.name}
                overlay={screen.overlay}
                items={screen.itemIds.map((id) => items.get(id)!).filter(Boolean)}
                dimmed={focus !== null && focus !== undefined && !connected(board, focus, screen.key)}
                selected={selected}
                onHover={(on) => setHovered(on ? screen.key : null)}
                onSelect={setSelected}
              />
            );
          })}
        </div>

        <div className="absolute bottom-4 right-4 flex items-center gap-2">
          <Button size="icon" variant="outline" className="size-8 bg-background" aria-label="Fit to screen" onClick={fit}>
            <Maximize className="size-4" />
          </Button>
          <div className="flex items-center rounded-md border bg-background">
            <Button size="icon" variant="ghost" className="size-8 rounded-r-none" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
              <Minus className="size-4" />
            </Button>
            <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">
              {Math.round(view.scale * 100)}%
            </span>
            <Button size="icon" variant="ghost" className="size-8 rounded-l-none" aria-label="Zoom in" onClick={() => zoomAt(1.2)}>
              <Plus className="size-4" />
            </Button>
          </div>
        </div>

        {board.unplaced.length > 0 && (
          <p className="absolute bottom-4 left-4 max-w-sm rounded-md border bg-background px-3 py-2 text-xs text-muted-foreground">
            Not on a screen (no Navigation Path):{" "}
            {board.unplaced.map((id) => items.get(id)?.name ?? id).join(", ")}
          </p>
        )}
      </div>

      {selectedItem && (
        <ItemPanel projectId={projectId} item={selectedItem} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}

/** A screen and the ones an arrow joins it to. */
function connected(board: StoryboardDto, focus: string, key: string) {
  return (
    focus === key ||
    board.edges.some((edge) => (edge.from === focus && edge.to === key) || (edge.to === focus && edge.from === key))
  );
}

function ScreenCard({
  card,
  name,
  overlay,
  items,
  dimmed,
  selected,
  onHover,
  onSelect,
}: {
  card: Placed;
  name: string;
  overlay: boolean;
  items: StoryboardItemDto[];
  dimmed: boolean;
  selected: string | null;
  onHover: (on: boolean) => void;
  onSelect: (id: string) => void;
}) {
  const states = items.map(itemState);
  const worst = WORST.find((state) => states.includes(state)) ?? "NONE";
  const cases = new Map(items.flatMap((item) => item.testCases.map((tc) => [tc.id, tc.status] as const)));
  const count = (status: ExecutionStatus) => [...cases.values()].filter((s) => s === status).length;
  const Icon = overlay ? MessageSquare : LayoutTemplate;

  return (
    <div
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-lg border bg-background shadow-sm transition-opacity",
        overlay && "border-dashed",
        dimmed && "opacity-40",
      )}
      style={{ left: card.x, top: card.y, width: card.width, height: card.height }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-label={overlay ? "Dialog or message" : "Screen"} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={name}>
          {name}
        </span>
        {items.length > 0 && <StateIcon state={worst} />}
      </div>
      <div className="py-1">
        {items.length === 0 ? (
          <p className="flex h-[34px] items-center px-3 text-xs text-muted-foreground">
            {overlay ? "Shown on the way" : "Passed through on the way"}
          </p>
        ) : (
          items.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn(
                "flex h-[30px] w-full items-center gap-2 px-3 text-left text-[13px] hover:bg-muted",
                selected === item.id && "bg-muted",
              )}
              onClick={() => onSelect(item.id)}
              title={`${item.id} ${item.name}`}
            >
              <StateIcon state={itemState(item)} className="size-3.5" />
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  /^sub/i.test(item.level) && "text-muted-foreground",
                  /removed/i.test(item.change) && "line-through",
                )}
              >
                {item.name}
              </span>
              <ChangeTag change={item.change} />
            </button>
          ))
        )}
      </div>
      {items.length > 0 && (
        <div className="mt-auto flex h-[34px] shrink-0 items-center gap-2 border-t px-3 text-[11px] text-muted-foreground">
          {cases.size === 0 ? (
            "No test cases yet"
          ) : (
            <>
              <span>
                {count("PASSED")}/{cases.size} passed
              </span>
              {count("FAILED") > 0 && <span className="text-status-failed">· {count("FAILED")} failed</span>}
              {count("BLOCKED") > 0 && <span className="text-status-blocked">· {count("BLOCKED")} blocked</span>}
              {count("NOT_RUN") > 0 && <span>· {count("NOT_RUN")} not run</span>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Edges({
  board,
  placed,
  back,
  focus,
}: {
  board: StoryboardDto;
  placed: Map<string, Placed>;
  back: Set<string>;
  focus: string | null;
}) {
  let below = Math.max(...[...placed.values()].map((card) => card.y + card.height));
  const backFrom = new Map<string, number>();
  const drawn = board.edges.flatMap((edge, index) => {
    const from = placed.get(edge.from);
    const to = placed.get(edge.to);
    if (!from || !to) return [];
    const isBack = back.has(`${edge.from}\u0000${edge.to}`) || to.column <= from.column;
    let d: string;
    let label: { x: number; y: number };
    if (!isBack) {
      const sx = from.x + from.width;
      const sy = from.y + PORT_Y;
      const tx = to.x;
      const ty = to.y + PORT_Y;
      const bend = Math.max((tx - sx) / 2, 40);
      d = `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx - 6} ${ty}`;
      label = { x: (sx + tx) / 2, y: (sy + ty) / 2 };
    } else {
      // Back to an earlier screen: out through the gap after the card, under
      // every card, and up the gap before the target — so it crosses none.
      below += 26;
      const lane = (backFrom.get(edge.from) ?? 0) * 6;
      backFrom.set(edge.from, (backFrom.get(edge.from) ?? 0) + 1);
      const sx = from.x + from.width;
      const sy = from.y + PORT_Y;
      const ox = sx + 16 + lane;
      const ix = to.x - 16 - lane;
      const ty = to.y + PORT_Y;
      const r = 8;
      d = [
        `M ${sx} ${sy} L ${ox - r} ${sy} Q ${ox} ${sy} ${ox} ${sy + r}`,
        `L ${ox} ${below - r} Q ${ox} ${below} ${ox - r} ${below}`,
        `L ${ix + r} ${below} Q ${ix} ${below} ${ix} ${below - r}`,
        `L ${ix} ${ty + r} Q ${ix} ${ty} ${ix + r} ${ty} L ${to.x - 6} ${ty}`,
      ].join(" ");
      label = { x: (ox + ix) / 2, y: below };
    }
    const lit = focus !== null && (edge.from === focus || edge.to === focus);
    const faded = focus !== null && !lit;
    return [{ edge, d, label, lit, faded, key: `${edge.from}-${edge.to}-${index}` }];
  });
  const height = below + 40;
  const width = Math.max(...[...placed.values()].map((card) => card.x + card.width)) + 40;

  return (
    <>
      <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width={width} height={height} aria-hidden>
        <defs>
          <marker id="sb-arrow" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-muted-foreground/70" />
          </marker>
          <marker id="sb-arrow-flow" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-primary" />
          </marker>
        </defs>
        {drawn.map(({ edge, d, lit, faded, key }) => (
          <path
            key={key}
            d={d}
            fill="none"
            markerEnd={`url(#${edge.kind === "flow" ? "sb-arrow-flow" : "sb-arrow"})`}
            strokeDasharray={edge.kind === "nav" ? "5 4" : undefined}
            strokeWidth={lit ? 2.5 : edge.kind === "flow" ? 2 : 1.5}
            className={cn(
              "transition-opacity",
              edge.kind === "flow" ? "stroke-primary/70" : "stroke-muted-foreground/60",
              lit && "stroke-primary",
              faded && "opacity-20",
            )}
          />
        ))}
        {/* The connector dots on each card, as in a pipeline graph. */}
        {[...placed.values()].map((card) => (
          <g key={card.key} className="fill-background stroke-muted-foreground/70" strokeWidth="1.5">
            {board.edges.some((e) => e.to === card.key && !back.has(`${e.from}\u0000${e.to}`)) && (
              <circle cx={card.x} cy={card.y + PORT_Y} r="4" />
            )}
            {board.edges.some((e) => e.from === card.key && !back.has(`${e.from}\u0000${e.to}`)) && (
              <circle cx={card.x + card.width} cy={card.y + PORT_Y} r="4" />
            )}
          </g>
        ))}
      </svg>
      {drawn
        .filter(({ edge }) => edge.labels.length > 0)
        .map(({ edge, label, faded, key }) => {
          const text =
            edge.labels.length > 2 ? `${edge.labels.slice(0, 2).join(", ")} +${edge.labels.length - 2}` : edge.labels.join(", ");
          return (
            <span
              key={`label-${key}`}
              title={edge.labels.join("\n")}
              className={cn(
                "absolute max-w-[104px] -translate-x-1/2 -translate-y-1/2 truncate rounded border bg-background px-1.5 py-0.5 text-[10px] leading-tight text-muted-foreground shadow-sm transition-opacity",
                faded && "opacity-20",
              )}
              style={{ left: label.x, top: label.y }}
            >
              {text}
            </span>
          );
        })}
    </>
  );
}

function ItemPanel({
  projectId,
  item,
  onClose,
}: {
  projectId: string;
  item: StoryboardItemDto;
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
    <aside className="absolute inset-y-0 right-0 z-10 flex w-full max-w-sm flex-col border-l bg-background shadow-lg sm:static sm:shadow-none">
      <div className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-xs text-muted-foreground">
            {item.id} · {item.level}
            {item.module && ` · ${item.module}`}
          </p>
          <p className="mt-0.5 font-semibold">{item.name}</p>
          {item.change && (
            <div className="mt-1">
              <ChangeTag change={item.change} />
            </div>
          )}
        </div>
        <Button size="icon" variant="ghost" className="size-8" aria-label="Close details" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm">
        <section>
          <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Test cases ({item.testCases.length})
          </h3>
          {item.testCases.length === 0 ? (
            <p className="text-muted-foreground">
              {item.requirementId
                ? "None yet: generate them from this requirement on the Requirements tab."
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
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</h3>
              <p className="whitespace-pre-wrap">{value}</p>
            </section>
          ))}
      </div>
    </aside>
  );
}
