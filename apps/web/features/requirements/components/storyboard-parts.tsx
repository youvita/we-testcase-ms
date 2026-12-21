"use client";

import type { PointerEvent as ReactPointerEvent } from "react";
import type { ExecutionStatus } from "@prisma/client";
import { CheckCircle2, Circle, CircleDashed, CircleSlash, GripVertical, LayoutTemplate, MessageSquare, XCircle } from "lucide-react";

import { cn } from "@/lib/utils";
import type { StoryboardDto, StoryboardItemDto } from "@wetestcase/dto";
import { arrowRoute, itemState, worstState, type Box, type ItemState } from "@/utils/storyboard-view";

/** The pieces the storyboard is drawn with: its cards, arrows and tags. */

export const STATE_ICON: Record<ItemState, { icon: typeof Circle; className: string; label: string; short: string }> = {
  FAILED: { icon: XCircle, className: "text-status-failed", label: "A test case failed", short: "Failed" },
  BLOCKED: { icon: CircleSlash, className: "text-status-blocked", label: "A test case is blocked", short: "Blocked" },
  NOT_RUN: { icon: CircleDashed, className: "text-muted-foreground", label: "Not run yet", short: "Not run" },
  PASSED: { icon: CheckCircle2, className: "text-status-passed", label: "All test cases passed", short: "Passed" },
  NONE: { icon: Circle, className: "text-muted-foreground/40", label: "No test cases yet", short: "No test cases" },
};

export function StateIcon({ state, className }: { state: ItemState; className?: string }) {
  const { icon: Icon, className: tone, label } = STATE_ICON[state];
  return <Icon className={cn("size-4 shrink-0", tone, className)} aria-label={label} />;
}

const CHANGE_STYLES: Record<string, string> = {
  new: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  updated: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  removed: "border-border bg-muted text-muted-foreground",
  "bug fix": "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

export function ChangeTag({ change }: { change: string }) {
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

/** The test cases of these features, each once, by status. */
export function caseCounts(items: StoryboardItemDto[]) {
  const cases = new Map(items.flatMap((item) => item.testCases.map((tc) => [tc.id, tc.status] as const)));
  const counts: Record<ExecutionStatus, number> = { PASSED: 0, FAILED: 0, BLOCKED: 0, NOT_RUN: 0 };
  for (const status of cases.values()) counts[status] += 1;
  return { total: cases.size, ...counts };
}

export function CaseTotals({ items }: { items: StoryboardItemDto[] }) {
  const counts = caseCounts(items);
  if (counts.total === 0) return <>No test cases yet</>;
  return (
    <>
      <span>
        {counts.PASSED}/{counts.total} passed
      </span>
      {counts.FAILED > 0 && <span className="text-status-failed">· {counts.FAILED} failed</span>}
      {counts.BLOCKED > 0 && <span className="text-status-blocked">· {counts.BLOCKED} blocked</span>}
      {counts.NOT_RUN > 0 && <span>· {counts.NOT_RUN} not run</span>}
    </>
  );
}

export type CardBox = Box & { key: string };

export function ScreenCard({
  card,
  name,
  overlay,
  items,
  compact,
  dimmed,
  selected,
  selectedItem,
  isMatch,
  onHover,
  onGrab,
  onSelect,
  onSelectItem,
}: {
  card: CardBox;
  name: string;
  overlay: boolean;
  items: StoryboardItemDto[];
  compact: boolean;
  dimmed: boolean;
  /** This screen is open in the side panel. */
  selected: boolean;
  selectedItem: string | null;
  /** Whether a feature is one the filter asks for; null when not filtering. */
  isMatch: ((item: StoryboardItemDto) => boolean) | null;
  onHover: (on: boolean) => void;
  onGrab: (event: ReactPointerEvent) => void;
  onSelect: () => void;
  onSelectItem: (id: string) => void;
}) {
  const Icon = overlay ? MessageSquare : LayoutTemplate;
  const matched = isMatch ? items.filter(isMatch).length : items.length;

  return (
    <div
      className={cn(
        "group absolute flex flex-col overflow-hidden rounded-lg border bg-background shadow-sm transition-[opacity,box-shadow]",
        overlay && "border-dashed",
        selected && "border-primary ring-2 ring-primary/30",
        dimmed && "opacity-35",
      )}
      style={{ left: card.x, top: card.y, width: card.width, height: card.height }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={`${name}: show how users get here and where they go next`}
        title="Click to see how users get here · drag to move"
        className="flex h-11 shrink-0 cursor-grab touch-none items-center gap-2 border-b px-2 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none active:cursor-grabbing"
        onPointerDown={onGrab}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect();
          }
        }}
      >
        <GripVertical className="size-3.5 shrink-0 text-muted-foreground/40 group-hover:text-muted-foreground" aria-hidden />
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-label={overlay ? "Dialog or message" : "Screen"} />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={name}>
          {name}
        </span>
        {compact && items.length > 0 && (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {isMatch ? `${matched}/` : ""}
            {items.length} feature{items.length === 1 ? "" : "s"}
          </span>
        )}
        {items.length > 0 && <StateIcon state={worstState(items)} />}
      </div>
      {!compact && (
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
                  selectedItem === item.id && "bg-muted",
                  isMatch && !isMatch(item) && "opacity-40",
                  isMatch?.(item) && "bg-primary/5 font-medium",
                )}
                onClick={() => onSelectItem(item.id)}
                title={`${item.id} ${item.name}`}
              >
                <StateIcon state={itemState(item)} className="size-3.5" />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    /^sub/i.test(item.level) && "pl-3 text-muted-foreground",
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
      )}
      {(compact || items.length > 0) && (
        <div className="mt-auto flex h-[34px] shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap border-t px-3 text-[11px] text-muted-foreground">
          {items.length === 0 ? (overlay ? "Shown on the way" : "Passed through on the way") : <CaseTotals items={items} />}
        </div>
      )}
    </div>
  );
}

// ── Arrows ────────────────────────────────────────────────────────────────

/** The arrows leave and arrive at the card's title row, as in a pipeline graph. */
const PORT_Y = 22;
const LANE = 26;

type Edge = StoryboardDto["edges"][number];

export type DrawnEdge = {
  edge: Edge;
  key: string;
  d: string;
  label: { x: number; y: number };
  /** Where it leaves and arrives, for the connector dots; none for a route back. */
  ports: { x: number; y: number }[];
};

/**
 * Every arrow's path between the cards where they stand now. Arrows back to
 * an earlier screen run in lanes under every card, so they cross none; the
 * lowest lane is returned so the board can make room for it.
 */
export function drawEdges(edges: Edge[], boxes: Map<string, CardBox>) {
  const cards = [...boxes.values()];
  let below = cards.length ? Math.max(...cards.map((card) => card.y + card.height)) : 0;
  const backFrom = new Map<string, number>();
  const drawn: DrawnEdge[] = [];

  edges.forEach((edge, index) => {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!from || !to) return;
    const key = `${edge.from}-${edge.to}-${index}`;
    const route = arrowRoute(from, to);

    if (route === "forward") {
      const sx = from.x + from.width;
      const sy = from.y + PORT_Y;
      const tx = to.x;
      const ty = to.y + PORT_Y;
      const bend = Math.max((tx - sx) / 2, 40);
      drawn.push({
        edge,
        key,
        d: `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx - 6} ${ty}`,
        label: { x: (sx + tx) / 2, y: (sy + ty) / 2 },
        ports: [
          { x: sx, y: sy },
          { x: tx, y: ty },
        ],
      });
      return;
    }

    if (route === "down" || route === "up") {
      const down = route === "down";
      const sx = from.x + from.width / 2;
      const sy = down ? from.y + from.height : from.y;
      const tx = to.x + to.width / 2;
      const ty = down ? to.y : to.y + to.height;
      const bend = Math.max(Math.abs(ty - sy) / 2, 30) * (down ? 1 : -1);
      drawn.push({
        edge,
        key,
        d: `M ${sx} ${sy} C ${sx} ${sy + bend}, ${tx} ${ty - bend}, ${tx} ${ty + (down ? -6 : 6)}`,
        label: { x: (sx + tx) / 2, y: (sy + ty) / 2 },
        ports: [
          { x: sx, y: sy },
          { x: tx, y: ty },
        ],
      });
      return;
    }

    // Back to an earlier screen: out through the gap after the card, under
    // every card, and up the gap before the target — so it crosses none.
    below += LANE;
    const lane = (backFrom.get(edge.from) ?? 0) * 6;
    backFrom.set(edge.from, (backFrom.get(edge.from) ?? 0) + 1);
    const sx = from.x + from.width;
    const sy = from.y + PORT_Y;
    const ox = sx + 16 + lane;
    const ix = to.x - 16 - lane;
    const ty = to.y + PORT_Y;
    const r = 8;
    drawn.push({
      edge,
      key,
      d: [
        `M ${sx} ${sy} L ${ox - r} ${sy} Q ${ox} ${sy} ${ox} ${sy + r}`,
        `L ${ox} ${below - r} Q ${ox} ${below} ${ox - r} ${below}`,
        `L ${ix + r} ${below} Q ${ix} ${below} ${ix} ${below - r}`,
        `L ${ix} ${ty + r} Q ${ix} ${ty} ${ix + r} ${ty} L ${to.x - 6} ${ty}`,
      ].join(" "),
      label: { x: (ox + ix) / 2, y: below },
      ports: [],
    });
  });

  return { drawn, below };
}

export function Edges({
  drawn,
  lit,
  faded,
}: {
  drawn: DrawnEdge[];
  lit: (edge: Edge) => boolean;
  faded: (edge: Edge) => boolean;
}) {
  const ports = new Map<string, { x: number; y: number }>();
  for (const { ports: points } of drawn) for (const point of points) ports.set(`${point.x},${point.y}`, point);

  return (
    <>
      <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" aria-hidden>
        <defs>
          <marker id="sb-arrow" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-muted-foreground/70" />
          </marker>
          <marker id="sb-arrow-flow" viewBox="0 0 10 10" refX="4" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-primary" />
          </marker>
        </defs>
        {drawn.map(({ edge, d, key }) => {
          const on = lit(edge);
          return (
            <path
              key={key}
              d={d}
              fill="none"
              markerEnd={`url(#${edge.kind === "flow" || on ? "sb-arrow-flow" : "sb-arrow"})`}
              strokeDasharray={edge.kind === "nav" ? "5 4" : undefined}
              strokeWidth={on ? 2.5 : edge.kind === "flow" ? 2 : 1.5}
              className={cn(
                "transition-opacity",
                edge.kind === "flow" ? "stroke-primary/70" : "stroke-muted-foreground/60",
                on && "stroke-primary",
                faded(edge) && "opacity-15",
              )}
            />
          );
        })}
        {/* The connector dots on each card, as in a pipeline graph. */}
        <g className="fill-background stroke-muted-foreground/70" strokeWidth="1.5">
          {[...ports.entries()].map(([key, point]) => (
            <circle key={key} cx={point.x} cy={point.y} r="4" />
          ))}
        </g>
      </svg>
      {drawn
        .filter(({ edge }) => edge.labels.length > 0)
        .map(({ edge, label, key }) => {
          const text =
            edge.labels.length > 2 ? `${edge.labels.slice(0, 2).join(", ")} +${edge.labels.length - 2}` : edge.labels.join(", ");
          const on = lit(edge);
          return (
            <span
              key={`label-${key}`}
              title={edge.labels.join("\n")}
              className={cn(
                "absolute -translate-x-1/2 -translate-y-1/2 truncate rounded border bg-background px-1.5 py-0.5 text-[10px] leading-tight text-muted-foreground shadow-sm transition-opacity",
                // A lit arrow says in full what moves the user.
                on ? "z-10 max-w-[220px] border-primary/40 text-foreground" : "max-w-[104px]",
                faded(edge) && "opacity-15",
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
