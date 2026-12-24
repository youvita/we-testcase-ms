"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionStatus } from "@prisma/client";
import {
  AlertTriangle,
  Keyboard,
  Loader2,
  Map as MapIcon,
  Maximize,
  Minus,
  Plus,
  Rows3,
  RotateCcw,
  Search,
  SquareStack,
  X,
} from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { StoryboardDto, StoryboardItemDto } from "@wetestcase/dto";
import { api, errorMessage } from "@/utils/api-client";
import { layoutStoryboard } from "@/utils/storyboard";
import {
  NO_FILTER,
  WORST,
  boundsOf,
  isFiltering,
  itemMatches,
  itemState,
  modulesOf,
  screenMatches,
  worstState,
  type ItemState,
  type StoryboardFilter,
} from "@/utils/storyboard-view";
import { Edges, ScreenCard, STATE_ICON, StateIcon, drawEdges, type CardBox } from "./storyboard-parts";
import { ItemPanel, ScreenPanel } from "./storyboard-panels";

/**
 * An IA document as a storyboard: a card per screen, the features done there
 * with how their test cases went, and arrows for where the user goes next —
 * read like a CI pipeline graph.
 *
 * Search and the status chips pick out screens and features; a screen's title
 * opens how users get there and where they go next. Cards can be dragged to
 * where they read best and are kept there in this browser, per document
 * version; Compact leaves the feature rows out to see a big flow at once.
 */

const PAD = 48;
const MIN_SCALE = 0.2;
const MAX_SCALE = 2;
const FIT_MIN_SCALE = 0.6;
const GRID = 8;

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
      <DialogContent className="flex h-[100dvh] max-w-none flex-col gap-0 p-0 sm:h-[94vh] sm:w-[97vw] sm:max-w-[97vw]">
        <div className="border-b px-5 py-3 pr-12">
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
            Each card is a screen with the features done on it; arrows show where the user goes next, as written in the IA
            sheet&apos;s Navigation Path and Next Screen. Click a screen&apos;s title to see its ways in and out, or drag it
            to move it.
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
          <Board key={`${board.docId}:${board.version}`} projectId={projectId} board={board} />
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
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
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
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm border border-dashed border-muted-foreground/60" aria-hidden />
          dialog or message
        </span>
      </span>
    </div>
  );
}

// ── Saved choices ─────────────────────────────────────────────────────────

type Positions = Record<string, { x: number; y: number }>;

const COMPACT_KEY = "wtc:storyboard-compact";

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or storage full: the choice lasts until the dialog closes.
  }
}

/** Where the person moved cards to, kept in this browser per document version and card size. */
function useMovedCards(key: string) {
  const [state, setState] = useState(() => ({ key, positions: readStored<Positions>(key, {}), dirty: false }));
  if (state.key !== key) setState({ key, positions: readStored<Positions>(key, {}), dirty: false });

  useEffect(() => {
    if (!state.dirty) return;
    writeStored(state.key, Object.keys(state.positions).length ? state.positions : null);
  }, [state]);

  const move = useCallback(
    (card: string, x: number, y: number) =>
      setState((current) => ({ ...current, positions: { ...current.positions, [card]: { x, y } }, dirty: true })),
    [],
  );
  const reset = useCallback(() => setState((current) => ({ ...current, positions: {}, dirty: true })), []);
  return { moved: state.key === key ? state.positions : {}, move, reset };
}

// ── Board ─────────────────────────────────────────────────────────────────

type Panel = { kind: "screen"; key: string } | { kind: "item"; id: string; from: string | null } | null;

type Drag =
  | { kind: "pan"; x: number; y: number; startX: number; startY: number }
  | { kind: "card"; key: string; x: number; y: number; startX: number; startY: number; moved: boolean };

function Board({ projectId, board }: { projectId: string; board: StoryboardDto }) {
  const [compact, setCompactState] = useState(() => readStored<boolean>(COMPACT_KEY, false));
  const setCompact = (value: boolean) => {
    setCompactState(value);
    writeStored(COMPACT_KEY, value || null);
  };
  const layout = useMemo(() => layoutStoryboard(board, { compact }), [board, compact]);
  const items = useMemo(() => new Map(board.items.map((item) => [item.id, item])), [board]);
  const screenItems = useMemo(
    () =>
      new Map(
        board.screens.map((screen) => [
          screen.key,
          screen.itemIds.map((id) => items.get(id)).filter((item): item is StoryboardItemDto => !!item),
        ]),
      ),
    [board, items],
  );
  const screenOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const screen of board.screens) for (const id of screen.itemIds) map.set(id, screen.key);
    return map;
  }, [board]);

  const { moved, move, reset } = useMovedCards(
    `wtc:storyboard:${board.docId}:v${board.version}:${compact ? "compact" : "detailed"}`,
  );
  const boxes = useMemo(() => {
    const map = new Map<string, CardBox>();
    for (const [key, card] of layout.placed) {
      const at = moved[key];
      map.set(key, { key, x: at?.x ?? card.x, y: at?.y ?? card.y, width: card.width, height: card.height });
    }
    return map;
  }, [layout, moved]);
  const { drawn, below } = useMemo(() => drawEdges(board.edges, boxes), [board.edges, boxes]);
  const bounds = useMemo(() => {
    const cards = boundsOf(boxes.values());
    // Room for the arrows routed under the cards and their labels.
    return { ...cards, height: Math.max(cards.y + cards.height, below + 16) - cards.y };
  }, [boxes, below]);

  // ── View: pan and zoom ──
  const viewport = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [view, setView] = useState({ scale: 1, x: PAD, y: PAD });
  const [smooth, setSmooth] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const drag = useRef<Drag | null>(null);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit = useCallback(() => {
    const box = viewport.current?.getBoundingClientRect();
    if (!box) return;
    const width = bounds.width + PAD * 2;
    const height = bounds.height + PAD * 2;
    // Shrunk only as far as it stays readable; a longer flow starts at its
    // first screen and scrolls sideways, as a pipeline graph does.
    const scale = Math.min(1, Math.max(FIT_MIN_SCALE, Math.min(box.width / width, box.height / height)));
    setSmooth(true);
    setView({
      scale,
      x: Math.max((box.width - width * scale) / 2, 0) + (PAD - bounds.x) * scale,
      y: Math.max((box.height - height * scale) / 2, 0) + (PAD - bounds.y) * scale,
    });
  }, [bounds]);

  // Fit when the board is first drawn, and when the cards change size or
  // go back to where they were laid out — not while one is being dragged.
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const [fitRequest, setFitRequest] = useState(0);
  useEffect(() => fitRef.current(), [compact, fitRequest]);

  const zoomAt = useCallback((factor: number | "reset", at?: { x: number; y: number }) => {
    setSmooth(factor === "reset" || at === undefined);
    setView((current) => {
      const box = viewport.current?.getBoundingClientRect();
      const point = at ?? { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) / 2 };
      const target = factor === "reset" ? 1 : current.scale * factor;
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, target));
      const ratio = scale / current.scale;
      return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
    });
  }, []);

  /** Bring a point of the board to the middle of the view. */
  const lookAt = useCallback((x: number, y: number, animate = true) => {
    const box = viewport.current?.getBoundingClientRect();
    if (!box) return;
    setSmooth(animate);
    setView((current) => ({ ...current, x: box.width / 2 - x * current.scale, y: box.height / 2 - y * current.scale }));
  }, []);

  const lookAtScreen = useCallback(
    (key: string) => {
      const card = boxes.get(key);
      if (card) lookAt(card.x + card.width / 2, card.y + Math.min(card.height, 240) / 2);
    },
    [boxes, lookAt],
  );

  // Scroll moves around; Ctrl/⌘ + scroll (and a trackpad pinch) zooms.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      setSmooth(false);
      if (event.ctrlKey || event.metaKey) {
        const box = element.getBoundingClientRect();
        zoomAt(Math.exp(-event.deltaY * 0.01), { x: event.clientX - box.left, y: event.clientY - box.top });
      } else {
        const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
        const dy = event.shiftKey && !event.deltaX ? 0 : event.deltaY;
        setView((current) => ({ ...current, x: current.x - dx, y: current.y - dy }));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // ── What is picked out ──
  const [filter, setFilter] = useState<StoryboardFilter>(NO_FILTER);
  const filtering = isFiltering(filter);
  const [hovered, setHovered] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [showMap, setShowMap] = useState(true);

  const matchedScreens = useMemo(
    () =>
      new Set(
        board.screens
          .filter((screen) => screenMatches(screen, screenItems.get(screen.key) ?? [], filter))
          .map((screen) => screen.key),
      ),
    [board.screens, screenItems, filter],
  );
  /** Matches in reading order: left to right, then top to bottom. */
  const matchOrder = useMemo(
    () =>
      [...matchedScreens].sort((a, b) => {
        const A = boxes.get(a)!;
        const B = boxes.get(b)!;
        return A.x - B.x || A.y - B.y;
      }),
    [matchedScreens, boxes],
  );
  const cursor = useRef(-1);
  useEffect(() => {
    cursor.current = -1;
  }, [filter]);

  const openScreen = useCallback(
    (key: string) => {
      setPanel({ kind: "screen", key });
      lookAtScreen(key);
    },
    [lookAtScreen],
  );
  const nextMatch = (step: 1 | -1) => {
    if (!filtering || matchOrder.length === 0) return;
    cursor.current = (cursor.current + step + matchOrder.length) % matchOrder.length;
    openScreen(matchOrder[cursor.current]!);
  };

  const selectedScreen = panel?.kind === "screen" ? panel.key : panel?.kind === "item" ? (screenOf.get(panel.id) ?? null) : null;
  const focus = hovered ?? selectedScreen;
  const isLit = (edge: { from: string; to: string }) => focus !== null && (edge.from === focus || edge.to === focus);
  const isFaded = (edge: { from: string; to: string }) =>
    (focus !== null && !isLit(edge)) || (filtering && !matchedScreens.has(edge.from) && !matchedScreens.has(edge.to));
  const neighbours = useMemo(() => {
    if (!focus) return null;
    const set = new Set([focus]);
    for (const edge of board.edges) {
      if (edge.from === focus) set.add(edge.to);
      if (edge.to === focus) set.add(edge.from);
    }
    return set;
  }, [focus, board.edges]);

  const stateCounts = useMemo(() => {
    const counts: Record<ItemState, number> = { FAILED: 0, BLOCKED: 0, NOT_RUN: 0, PASSED: 0, NONE: 0 };
    for (const item of board.items) if (!/^module$/i.test(item.level)) counts[itemState(item)] += 1;
    return counts;
  }, [board.items]);
  const modules = useMemo(() => modulesOf(board.items), [board.items]);

  // ── Keyboard ──
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const keys: Record<string, () => void> = {
        "/": () => search.current?.focus(),
        f: fit,
        "0": () => zoomAt("reset"),
        "+": () => zoomAt(1.2),
        "=": () => zoomAt(1.2),
        "-": () => zoomAt(1 / 1.2),
        c: () => setCompact(!compact),
        m: () => setShowMap((on) => !on),
      };
      const run = keys[event.key];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const movedAny = Object.keys(moved).length > 0;
  const panelScreen = panel?.kind === "screen" ? board.screens.find((screen) => screen.key === panel.key) : undefined;
  const panelItem = panel?.kind === "item" ? items.get(panel.id) : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar
        search={search}
        filter={filter}
        setFilter={setFilter}
        stateCounts={stateCounts}
        modules={modules}
        matches={filtering ? matchOrder.length : null}
        onNext={nextMatch}
        compact={compact}
        setCompact={setCompact}
        canReset={movedAny}
        onReset={() => {
          reset();
          setFitRequest((n) => n + 1);
        }}
      />
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={viewport}
          className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden bg-muted/40 bg-[radial-gradient(hsl(var(--border))_1px,transparent_1px)] active:cursor-grabbing"
          style={{
            backgroundSize: `${20 * view.scale}px ${20 * view.scale}px`,
            backgroundPosition: `${view.x}px ${view.y}px`,
          }}
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest("button,a,[data-no-pan]")) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setSmooth(false);
            drag.current = { kind: "pan", x: view.x, y: view.y, startX: event.clientX, startY: event.clientY };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start) return;
            const dx = event.clientX - start.startX;
            const dy = event.clientY - start.startY;
            if (start.kind === "pan") {
              setView((current) => ({ ...current, x: start.x + dx, y: start.y + dy }));
              return;
            }
            if (!start.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
            start.moved = true;
            const snap = (value: number) => Math.round(value / GRID) * GRID;
            move(start.key, snap(start.x + dx / view.scale), snap(start.y + dy / view.scale));
          }}
          onPointerUp={() => {
            const start = drag.current;
            drag.current = null;
            if (start?.kind === "card" && !start.moved) {
              setPanel((current) => (current?.kind === "screen" && current.key === start.key ? null : { kind: "screen", key: start.key }));
            }
          }}
          onPointerCancel={() => (drag.current = null)}
        >
          <div
            className={cn("absolute left-0 top-0 origin-top-left", smooth && "transition-transform duration-300 ease-out")}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          >
            <Edges drawn={drawn} lit={isLit} faded={isFaded} />
            {board.screens.map((screen) => {
              const card = boxes.get(screen.key)!;
              return (
                <ScreenCard
                  key={screen.key}
                  card={card}
                  name={screen.name}
                  overlay={screen.overlay}
                  items={screenItems.get(screen.key) ?? []}
                  compact={compact}
                  dimmed={(filtering && !matchedScreens.has(screen.key)) || (neighbours !== null && !neighbours.has(screen.key))}
                  selected={panel?.kind === "screen" && panel.key === screen.key}
                  selectedItem={panel?.kind === "item" ? panel.id : null}
                  isMatch={filtering ? (item) => itemMatches(item, filter) : null}
                  onHover={(on) => setHovered(on ? screen.key : null)}
                  onGrab={(event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    viewport.current?.setPointerCapture(event.pointerId);
                    setSmooth(false);
                    drag.current = {
                      kind: "card",
                      key: screen.key,
                      x: card.x,
                      y: card.y,
                      startX: event.clientX,
                      startY: event.clientY,
                      moved: false,
                    };
                  }}
                  onSelect={() => openScreen(screen.key)}
                  onSelectItem={(id) => setPanel({ kind: "item", id, from: screen.key })}
                />
              );
            })}
          </div>

          <div className="absolute bottom-4 right-4 flex flex-col items-end gap-2" data-no-pan>
            {showMap && (
              <Minimap
                boxes={boxes}
                bounds={bounds}
                view={view}
                size={size}
                tone={(key) => worstState(screenItems.get(key) ?? [])}
                dimmed={(key) => filtering && !matchedScreens.has(key)}
                selected={selectedScreen}
                onJump={(x, y) => lookAt(x, y, false)}
              />
            )}
            <div className="flex items-center gap-2">
              <ShortcutsHint />
              <IconButton label={showMap ? "Hide the map (M)" : "Show the map (M)"} pressed={showMap} onClick={() => setShowMap((on) => !on)}>
                <MapIcon className="size-4" />
              </IconButton>
              <IconButton label="Fit to screen (F)" onClick={fit}>
                <Maximize className="size-4" />
              </IconButton>
              <div className="flex items-center rounded-md border bg-background">
                <Button size="icon" variant="ghost" className="size-8 rounded-r-none" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
                  <Minus className="size-4" />
                </Button>
                <button
                  type="button"
                  className="h-8 w-12 text-center text-xs tabular-nums text-muted-foreground hover:text-foreground"
                  title="Back to 100% (0)"
                  onClick={() => zoomAt("reset")}
                >
                  {Math.round(view.scale * 100)}%
                </button>
                <Button size="icon" variant="ghost" className="size-8 rounded-l-none" aria-label="Zoom in" onClick={() => zoomAt(1.2)}>
                  <Plus className="size-4" />
                </Button>
              </div>
            </div>
          </div>

          {board.unplaced.length > 0 && (
            <p
              className="absolute bottom-4 left-4 max-w-sm rounded-md border bg-background px-3 py-2 text-xs text-muted-foreground"
              data-no-pan
            >
              Not on a screen (none named in Navigation Path or Next Screen):{" "}
              {board.unplaced.map((id) => items.get(id)?.name ?? id).join(", ")}
            </p>
          )}
        </div>

        {panelScreen && (
          <ScreenPanel
            board={board}
            screen={panelScreen}
            items={items}
            onOpenScreen={openScreen}
            onOpenItem={(id) => setPanel({ kind: "item", id, from: panelScreen.key })}
            onClose={() => setPanel(null)}
          />
        )}
        {panel?.kind === "item" && panelItem && (
          <ItemPanel
            projectId={projectId}
            item={panelItem}
            screenName={board.screens.find((screen) => screen.key === screenOf.get(panelItem.id))?.name ?? null}
            onBack={panel.from ? () => setPanel({ kind: "screen", key: panel.from! }) : undefined}
            onClose={() => setPanel(null)}
          />
        )}
      </div>
    </div>
  );
}

// ── Toolbar ───────────────────────────────────────────────────────────────

function Toolbar({
  search,
  filter,
  setFilter,
  stateCounts,
  modules,
  matches,
  onNext,
  compact,
  setCompact,
  canReset,
  onReset,
}: {
  search: React.RefObject<HTMLInputElement | null>;
  filter: StoryboardFilter;
  setFilter: (filter: StoryboardFilter) => void;
  stateCounts: Record<ItemState, number>;
  modules: string[];
  /** Screens the filter picks out; null when not filtering. */
  matches: number | null;
  onNext: (step: 1 | -1) => void;
  compact: boolean;
  setCompact: (compact: boolean) => void;
  canReset: boolean;
  onReset: () => void;
}) {
  const toggleState = (state: ItemState) =>
    setFilter({
      ...filter,
      states: filter.states.includes(state) ? filter.states.filter((s) => s !== state) : [...filter.states, state],
    });

  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
      <div className="relative w-full sm:w-64">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={search}
          value={filter.query}
          onChange={(event) => setFilter({ ...filter, query: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onNext(event.shiftKey ? -1 : 1);
            }
          }}
          placeholder="Find a screen or feature  ( / )"
          aria-label="Find a screen or feature"
          className="h-8 pl-8 pr-8"
        />
        {filter.query && (
          <button
            type="button"
            className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            aria-label="Clear the search"
            onClick={() => setFilter({ ...filter, query: "" })}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Show features whose test cases">
        {WORST.map((state) => {
          const { short, label } = STATE_ICON[state];
          const on = filter.states.includes(state);
          return (
            <button
              key={state}
              type="button"
              aria-pressed={on}
              title={`${label}: show only these features`}
              disabled={stateCounts[state] === 0 && !on}
              onClick={() => toggleState(state)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors disabled:opacity-40",
                on ? "border-primary bg-primary/10 text-foreground" : "bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <StateIcon state={state} className="size-3.5" />
              {short}
              <span className="tabular-nums">{stateCounts[state]}</span>
            </button>
          );
        })}
      </div>

      {modules.length > 1 && (
        <select
          value={filter.module ?? ""}
          onChange={(event) => setFilter({ ...filter, module: event.target.value || null })}
          aria-label="Module"
          className="h-7 max-w-[200px] rounded-md border bg-background px-2 text-xs"
        >
          <option value="">All modules</option>
          {modules.map((module) => (
            <option key={module} value={module}>
              {module}
            </option>
          ))}
        </select>
      )}

      {matches !== null && (
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {matches === 0 ? "No screen matches" : `${matches} screen${matches === 1 ? "" : "s"} · Enter for the next`}
          <button type="button" className="underline-offset-2 hover:text-foreground hover:underline" onClick={() => setFilter(NO_FILTER)}>
            Clear
          </button>
        </span>
      )}

      <div className="ml-auto flex items-center gap-2">
        {canReset && (
          <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={onReset} title="Put every card back where it was laid out">
            <RotateCcw className="size-3.5" />
            Reset layout
          </Button>
        )}
        <div className="flex items-center rounded-md border bg-background p-0.5" role="group" aria-label="Card size">
          <button
            type="button"
            aria-pressed={!compact}
            onClick={() => setCompact(false)}
            title="Show every feature on its screen (C)"
            className={cn(
              "flex h-6 items-center gap-1.5 rounded px-2 text-xs",
              !compact ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Rows3 className="size-3.5" /> Detailed
          </button>
          <button
            type="button"
            aria-pressed={compact}
            onClick={() => setCompact(true)}
            title="Screens only, to see a big flow at once (C)"
            className={cn(
              "flex h-6 items-center gap-1.5 rounded px-2 text-xs",
              compact ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <SquareStack className="size-3.5" /> Compact
          </button>
        </div>
      </div>
    </div>
  );
}

function IconButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      size="icon"
      variant="outline"
      className={cn("size-8 bg-background", pressed && "bg-muted")}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Drag the background", "Move around"],
  ["Scroll · Shift + scroll", "Move up/down · sideways"],
  ["Ctrl/⌘ + scroll, pinch", "Zoom"],
  ["Drag a card's title", "Move the card"],
  ["Click a card's title", "How users get there and go on"],
  ["/", "Find a screen or feature"],
  ["Enter · Shift + Enter", "Next · previous match"],
  ["F", "Fit to screen"],
  ["0", "Back to 100%"],
  ["+ / −", "Zoom in / out"],
  ["C", "Detailed or compact cards"],
  ["M", "Show or hide the map"],
];

function ShortcutsHint() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant="outline" className="size-8 bg-background" aria-label="Mouse and keyboard shortcuts">
          <Keyboard className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" align="end" className="p-3">
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-xs">
          {SHORTCUTS.map(([keys, does]) => (
            <div key={keys} className="contents">
              <dt className="font-medium">{keys}</dt>
              <dd className="text-muted-foreground">{does}</dd>
            </div>
          ))}
        </dl>
      </TooltipContent>
    </Tooltip>
  );
}

// ── Minimap ───────────────────────────────────────────────────────────────

const MAP_WIDTH = 200;
const MAP_HEIGHT = 120;

const MAP_TONE: Record<ItemState, string> = {
  FAILED: "bg-status-failed",
  BLOCKED: "bg-status-blocked",
  NOT_RUN: "bg-muted-foreground/50",
  PASSED: "bg-status-passed",
  NONE: "bg-muted-foreground/25",
};

/** The whole board small, with the part in view outlined: click or drag to go there. */
function Minimap({
  boxes,
  bounds,
  view,
  size,
  tone,
  dimmed,
  selected,
  onJump,
}: {
  boxes: Map<string, CardBox>;
  bounds: { x: number; y: number; width: number; height: number };
  view: { scale: number; x: number; y: number };
  size: { width: number; height: number };
  tone: (key: string) => ItemState;
  dimmed: (key: string) => boolean;
  selected: string | null;
  onJump: (x: number, y: number) => void;
}) {
  const margin = 24;
  const world = {
    x: bounds.x - margin,
    y: bounds.y - margin,
    width: bounds.width + margin * 2,
    height: bounds.height + margin * 2,
  };
  const ratio = Math.min(MAP_WIDTH / world.width, MAP_HEIGHT / world.height);
  const width = world.width * ratio;
  const height = world.height * ratio;
  const seen = {
    x: (-view.x / view.scale - world.x) * ratio,
    y: (-view.y / view.scale - world.y) * ratio,
    width: (size.width / view.scale) * ratio,
    height: (size.height / view.scale) * ratio,
  };
  const jump = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onJump(world.x + (event.clientX - box.left) / ratio, world.y + (event.clientY - box.top) / ratio);
  };

  return (
    <div
      className="relative cursor-pointer overflow-hidden rounded-md border bg-background/95 shadow-sm"
      style={{ width, height }}
      role="img"
      aria-label="Map of the whole storyboard"
      onPointerDown={(event) => {
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        jump(event);
      }}
      onPointerMove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && jump(event)}
    >
      {[...boxes.values()].map((card) => (
        <div
          key={card.key}
          className={cn(
            "absolute rounded-[1px]",
            MAP_TONE[tone(card.key)],
            dimmed(card.key) && "opacity-30",
            selected === card.key && "ring-1 ring-primary",
          )}
          style={{
            left: (card.x - world.x) * ratio,
            top: (card.y - world.y) * ratio,
            width: Math.max(card.width * ratio, 2),
            height: Math.max(card.height * ratio, 2),
          }}
        />
      ))}
      <div
        className="pointer-events-none absolute rounded-sm border-2 border-primary/70 bg-primary/5"
        style={{ left: seen.x, top: seen.y, width: seen.width, height: seen.height }}
      />
    </div>
  );
}
