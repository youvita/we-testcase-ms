import type { ExecutionStatus } from "@prisma/client";
import type { StoryboardDto, StoryboardItemDto } from "@wetestcase/dto";

/**
 * What the storyboard view shows and how it routes its arrows, kept apart
 * from the component so it can be tested: the filters (search, how the test
 * cases went, module) and where an arrow runs once the user has moved cards.
 */

/** How an item's test cases went: the worst of them, or none yet. */
export type ItemState = ExecutionStatus | "NONE";

export const WORST: ItemState[] = ["FAILED", "BLOCKED", "NOT_RUN", "PASSED", "NONE"];

export function itemState(item: Pick<StoryboardItemDto, "testCases">): ItemState {
  const statuses = item.testCases.map((tc) => tc.status);
  if (!statuses.length) return "NONE";
  if (statuses.includes("FAILED")) return "FAILED";
  if (statuses.includes("BLOCKED")) return "BLOCKED";
  if (statuses.every((status) => status === "PASSED")) return "PASSED";
  return "NOT_RUN";
}

export function worstState(items: Pick<StoryboardItemDto, "testCases">[]): ItemState {
  const states = items.map(itemState);
  return WORST.find((state) => states.includes(state)) ?? "NONE";
}

export type StoryboardFilter = {
  /** Screen or feature name, or a feature's Item ID. */
  query: string;
  /** Features whose test cases went one of these ways; empty for any. */
  states: ItemState[];
  /** Features of this module; null for any. */
  module: string | null;
};

export const NO_FILTER: StoryboardFilter = { query: "", states: [], module: null };

export function isFiltering(filter: StoryboardFilter) {
  return filter.query.trim() !== "" || filter.states.length > 0 || filter.module !== null;
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** A feature the filter asks for. */
export function itemMatches(item: StoryboardItemDto, filter: StoryboardFilter) {
  const query = normalize(filter.query);
  if (query && !normalize(item.name).includes(query) && !item.id.toLowerCase().startsWith(query)) return false;
  if (filter.states.length && !filter.states.includes(itemState(item))) return false;
  if (filter.module !== null && item.module !== filter.module) return false;
  return true;
}

/**
 * A screen the filter asks for: one with a feature it asks for, or, when only
 * searching, one whose name is searched for.
 */
export function screenMatches(
  screen: Pick<StoryboardDto["screens"][number], "name">,
  items: StoryboardItemDto[],
  filter: StoryboardFilter,
) {
  if (!isFiltering(filter)) return true;
  if (items.some((item) => itemMatches(item, filter))) return true;
  const query = normalize(filter.query);
  return query !== "" && !filter.states.length && filter.module === null && normalize(screen.name).includes(query);
}

/** The modules the features belong to, in sheet order. */
export function modulesOf(items: StoryboardItemDto[]) {
  return [...new Set(items.map((item) => item.module).filter((module): module is string => !!module))];
}

// ── Arrows ────────────────────────────────────────────────────────────────

export type Box = { x: number; y: number; width: number; height: number };

/**
 * Which way an arrow runs between two cards where they stand now:
 * - forward: the target is to the right, title row to title row;
 * - down / up: the cards share a column, bottom edge to top edge;
 * - back: the target is to the left, routed under every card.
 */
export function arrowRoute(from: Box, to: Box): "forward" | "down" | "up" | "back" {
  const GAP = 24;
  if (to.x >= from.x + from.width + GAP) return "forward";
  const overlap = Math.min(from.x + from.width, to.x + to.width) - Math.max(from.x, to.x);
  if (overlap > 0) {
    if (to.y >= from.y + from.height + GAP) return "down";
    if (to.y + to.height + GAP <= from.y) return "up";
  }
  return "back";
}

/** The rectangle around every card. */
export function boundsOf(boxes: Iterable<Box>) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }
  if (minX === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
