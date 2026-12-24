/**
 * The storyboard of an IA sheet (public/templates/IA_Template.xlsx): one
 * card per screen, arrows for how the user moves between them. Read from the
 * document's stored text (utils/excel-document.ts writes each IA row as
 * "Row 11:" and "- Column: value" lines), so it is exactly what the PM wrote —
 * no AI.
 *
 * - Navigation Path "Home > Payments > Payment History > select a payment" is
 *   a chain of screens. A lower-case, several-word segment ("select a payment")
 *   is what the user does, written on the arrow to the next screen.
 * - Next Screen "Filter panel → Payment History" is where the user goes after
 *   the steps, hop by hop. "Stays on Payment History" (or the older "Same
 *   screen") stays put. With no path to go by, it still says which screen the
 *   item is on: a card without arrows, as the way there is not written.
 * - A feature sits on the screen at the end of its path. A sub-feature whose
 *   path is "Same as parent" sits where its parent lands: Verify OTP on OTP
 *   Verification, after 2FA Login on Login.
 */

export type StoryboardItem = {
  /** Item ID, "1.1.2": the code of the requirement read from this row. */
  id: string;
  parentId: string | null;
  level: string;
  name: string;
  /** New, Updated, Removed, Bug Fix… as written. */
  change: string;
  module: string | null;
  navigationPath: string;
  nextScreen: string;
  steps: string;
  rules: string;
  role: string;
  priority: string;
  questions: string;
};

export type StoryboardScreen = {
  key: string;
  name: string;
  /** A dialog, panel, toast or message rather than a page. */
  overlay: boolean;
  /** Ids of the items done on this screen, in sheet order. */
  itemIds: string[];
};

export type StoryboardEdge = {
  from: string;
  to: string;
  /** "nav": part of a Navigation Path; "flow": where the steps lead. */
  kind: "nav" | "flow";
  /** What moves the user: "select a payment", or the items whose steps do. */
  labels: string[];
};

export type Storyboard = {
  screens: StoryboardScreen[];
  edges: StoryboardEdge[];
  items: StoryboardItem[];
  /** Items with no screen to put them on (none named, and no parent on one). */
  unplaced: string[];
};

const FIELDS = {
  level: /^level\b/,
  id: /^item id\b/,
  parentId: /^parent id\b/,
  name: /^name\b/,
  change: /^change type\b/,
  navigationPath: /^navigation path\b/,
  nextScreen: /^next screen\b/,
  steps: /^steps\b/,
  rules: /^business rules\b/,
  role: /^user role\b/,
  priority: /^priority\b/,
  questions: /^open questions\b/,
} as const;

type Field = keyof typeof FIELDS;

/** A document read from the IA template: its rows carry these columns. */
export function isStoryboardText(content: string) {
  return /^- Navigation Path\b[^:\n]*:/m.test(content) && /^- Next Screen\b[^:\n]*:/m.test(content);
}

/** The IA rows in the stored text, in sheet order. */
export function readIaItems(content: string): StoryboardItem[] {
  const items: StoryboardItem[] = [];
  let moduleName: string | null = null;
  let current: Partial<Record<Field, string>> | null = null;
  let field: Field | null = null;

  const finish = () => {
    if (current?.id && current.name) {
      items.push({
        id: current.id,
        parentId: current.parentId || null,
        level: current.level ?? "",
        name: current.name,
        change: current.change ?? "",
        module: moduleName,
        navigationPath: current.navigationPath ?? "",
        nextScreen: current.nextScreen ?? "",
        steps: current.steps ?? "",
        rules: current.rules ?? "",
        role: current.role ?? "",
        priority: current.priority ?? "",
        questions: current.questions ?? "",
      });
    }
    current = null;
    field = null;
  };

  for (const line of content.split("\n")) {
    const heading = /^#{2,3}\s+(.*)$/.exec(line);
    if (heading) {
      finish();
      const named = /^Module\s+(?:[\d.]+\s*:\s*)?(.*)$/i.exec(heading[1]!.trim());
      if (named) moduleName = named[1]!.trim() || null;
      continue;
    }
    if (/^Row \d+:\s*$/.test(line)) {
      finish();
      current = {};
      continue;
    }
    if (!current) continue;
    const labelled = /^- ([^:]+?):\s?(.*)$/.exec(line);
    if (labelled) {
      const label = labelled[1]!.toLowerCase().replace(/\*|\(auto\)/g, "").trim();
      field = (Object.keys(FIELDS) as Field[]).find((key) => FIELDS[key].test(label)) ?? null;
      if (field) current[field] = labelled[2]!.trim();
      continue;
    }
    // A multi-line value goes on indented.
    if (field && /^\s{2,}\S/.test(line)) {
      current[field] = `${current[field] ?? ""}\n${line.trim()}`;
      continue;
    }
    if (line.trim()) field = null;
  }
  finish();
  return items;
}

const SAME_AS_PARENT = /^(same as (the )?parent|as parent|same|-|—)?$/i;
const SAME_SCREEN = /^(same (screen|page|view)|stays?( on\b.*)?|no change|-|—)$/i;
/** "Stays on Payment History" names the screen; "stays on the same screen" does not. */
const STAYS_ON = /^stays? on (?!(?:the |this )?(?:same|current|screen|page|view)\b)(.+)$/i;
const OVERLAY = /\b(dialog|modal|pop-?up|panel|sheet|toast|snackbar|message|alert|drawer|menu|picker|bottom sheet)\b/i;

/** "Export dialog → back to Payment History" → ["Export dialog", "Payment History"]. */
function hops(text: string) {
  return text
    .split(/\s*(?:→|->|⇒|=>|>)\s*/)
    .map(screenName)
    .filter(Boolean);
}

function screenName(text: string) {
  return text
    .replace(/\(.*?\)/g, "")
    .replace(/^(then\s+)?(back to|return(s)? to|go(es)? to|goes back to|to)\s+/i, "")
    .replace(/[.;:,]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "select a payment": what the user does, not a screen. */
function isAction(segment: string) {
  return /^[a-z]/.test(segment) && segment.includes(" ");
}

const keyOf = (name: string) => name.toLowerCase();

export function buildStoryboard(content: string): Storyboard {
  const items = readIaItems(content);
  const screens = new Map<string, StoryboardScreen>();
  const edges = new Map<string, StoryboardEdge>();
  const unplaced: string[] = [];
  /** Where each item's steps happen, and where the user is when they end. */
  const at = new Map<string, { from: string | null; landing: string | null }>();

  const screen = (name: string) => {
    const key = keyOf(name);
    if (!screens.has(key)) screens.set(key, { key, name, overlay: OVERLAY.test(name), itemIds: [] });
    return key;
  };
  const edge = (from: string, to: string, kind: StoryboardEdge["kind"], label?: string) => {
    if (from === to) return;
    const id = `${from}\u0000${to}`;
    const existing = edges.get(id);
    const found = existing ?? { from, to, kind, labels: [] };
    if (!existing) edges.set(id, found);
    // A flow over a navigation arrow makes it part of the flow.
    if (kind === "flow") found.kind = "flow";
    if (label && !found.labels.includes(label)) found.labels.push(label);
  };

  for (const item of items) {
    // Left out at upload already; an older text may still have one.
    if (/cancel/i.test(item.change)) continue;

    let from: string | null = null;
    let pendingAction: string | undefined;
    const path = item.navigationPath.split("\n")[0]!.trim();
    if (SAME_AS_PARENT.test(path)) {
      const parent = item.parentId ? at.get(item.parentId) : undefined;
      from = parent?.landing ?? parent?.from ?? null;
    } else {
      const segments = path
        .split(/\s*(?:>|›|»|→|->)\s*/)
        .map((segment) => segment.trim())
        .filter(Boolean);
      for (const segment of segments) {
        if (isAction(segment)) {
          pendingAction = pendingAction ? `${pendingAction}, ${segment}` : segment;
          continue;
        }
        const key = screen(screenName(segment) || segment);
        if (from) edge(from, key, "nav", pendingAction);
        pendingAction = undefined;
        from = key;
      }
    }

    if (!from) {
      const stays = STAYS_ON.exec(item.nextScreen.split(/\n|;/)[0]!.trim());
      const name = stays && screenName(stays[1]!);
      if (name) from = screen(name[0]!.toUpperCase() + name.slice(1));
    }

    let landing = from;
    for (const line of item.nextScreen.split(/\n|;/)) {
      const text = line.trim();
      if (!text || SAME_SCREEN.test(text)) continue;
      let previous = from;
      for (const hop of hops(text)) {
        if (SAME_SCREEN.test(hop)) continue;
        const key = screen(hop);
        if (previous) edge(previous, key, "flow", pendingAction ?? item.name);
        pendingAction = undefined;
        previous = key;
      }
      // The first line is where the steps lead; others are alternatives.
      if (landing === from && previous) landing = previous;
    }

    at.set(item.id, { from, landing });
    const place = from ?? landing;
    if (place) screens.get(place)!.itemIds.push(item.id);
    else unplaced.push(item.id);
  }

  return {
    screens: [...screens.values()],
    edges: [...edges.values()],
    items: items.filter((item) => !/cancel/i.test(item.change)),
    unplaced,
  };
}

// ── Layout ────────────────────────────────────────────────────────────────

export const CARD_WIDTH = 264;
const COLUMN_GAP = 112;
const ROW_GAP = 40;
const COMPACT_ROW_GAP = 28;
const CARD_HEADER = 44;
const CARD_ITEM = 30;
const CARD_FOOTER = 34;
const CARD_EMPTY = 34;

/**
 * A card's height: its title, a row per feature and the test case totals.
 * Compact cards leave the feature rows out, to see a big flow at once.
 */
export function cardHeight(itemCount: number, compact = false) {
  // + the borders.
  if (compact) return CARD_HEADER + CARD_FOOTER + 2;
  // + the body's padding and the borders.
  return CARD_HEADER + (itemCount ? itemCount * CARD_ITEM + CARD_FOOTER : CARD_EMPTY) + 12;
}

export type Placed = { key: string; x: number; y: number; width: number; height: number; column: number };

/**
 * Left to right like a pipeline: each screen one column after the furthest
 * screen that leads to it. Arrows back (Filter panel → Payment History) are
 * left out of that, so a round trip does not push screens on forever.
 */
export function layoutStoryboard(board: Pick<Storyboard, "screens" | "edges">, { compact = false } = {}) {
  const keys = board.screens.map((screen) => screen.key);
  const order = new Map(keys.map((key, index) => [key, index]));
  const out = new Map<string, string[]>(keys.map((key) => [key, []]));
  for (const { from, to } of board.edges) out.get(from)?.push(to);

  // Arrows that close a loop, found depth first in sheet order.
  const back = new Set<string>();
  const state = new Map<string, "open" | "done">();
  const visit = (key: string) => {
    state.set(key, "open");
    for (const next of out.get(key) ?? []) {
      if (state.get(next) === "open") back.add(`${key}\u0000${next}`);
      else if (!state.has(next)) visit(next);
    }
    state.set(key, "done");
  };
  const incoming = new Set(board.edges.map((e) => e.to));
  for (const key of keys) if (!incoming.has(key) && !state.has(key)) visit(key);
  for (const key of keys) if (!state.has(key)) visit(key);

  const forward = board.edges.filter((e) => !back.has(`${e.from}\u0000${e.to}`));
  const column = new Map<string, number>(keys.map((key) => [key, 0]));
  // Longest path: as many passes as there are screens is always enough.
  for (let pass = 0; pass < keys.length; pass++) {
    let moved = false;
    for (const { from, to } of forward) {
      const next = column.get(from)! + 1;
      if (next > column.get(to)!) {
        column.set(to, next);
        moved = true;
      }
    }
    if (!moved) break;
  }

  const columns: string[][] = [];
  for (const key of keys) (columns[column.get(key)!] ??= []).push(key);
  // Each column ordered by where the screens leading to it sit, to keep
  // arrows from crossing; sheet order breaks ties.
  const row = new Map<string, number>();
  columns.forEach((list, index) => {
    if (index > 0) {
      const parents = (key: string) =>
        forward.filter((e) => e.to === key && row.has(e.from)).map((e) => row.get(e.from)!);
      const weight = (key: string) => {
        const rows = parents(key);
        return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : Number.MAX_SAFE_INTEGER;
      };
      list.sort((a, b) => weight(a) - weight(b) || order.get(a)! - order.get(b)!);
    }
    list.forEach((key, i) => row.set(key, i));
  });

  const gap = compact ? COMPACT_ROW_GAP : ROW_GAP;
  const counts = new Map(board.screens.map((screen) => [screen.key, screen.itemIds.length]));
  const placed = new Map<string, Placed>();
  let height = 0;
  columns.forEach((list, index) => {
    let y = 0;
    for (const key of list ?? []) {
      const h = cardHeight(counts.get(key) ?? 0, compact);
      placed.set(key, { key, x: index * (CARD_WIDTH + COLUMN_GAP), y, width: CARD_WIDTH, height: h, column: index });
      y += h + gap;
    }
    height = Math.max(height, y - gap);
  });
  // Columns centred on the tallest one, as a pipeline graph reads.
  columns.forEach((list) => {
    const cards = (list ?? []).map((key) => placed.get(key)!);
    const used = cards.reduce((sum, card) => sum + card.height, 0) + gap * Math.max(cards.length - 1, 0);
    const offset = (height - used) / 2;
    for (const card of cards) card.y += offset;
  });

  return {
    placed,
    back,
    width: Math.max(columns.length * (CARD_WIDTH + COLUMN_GAP) - COLUMN_GAP, CARD_WIDTH),
    height: Math.max(height, 0),
  };
}
