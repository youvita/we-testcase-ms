import {
  IA_CHANGE_TYPES,
  IA_FIELD_LABELS,
  IA_LEVEL_LABELS,
  IA_LEVELS,
  IA_TEXT_FIELDS,
  type IaChangeDto,
  type IaItemDto,
  type IaLevel,
  type IaTextField,
} from "@wetestcase/dto";

/**
 * The project's IA as a tree of items, numbered as the IA template numbers
 * them (public/templates/IA_Template.xlsx): a module is "1", its features
 * "1.1", "1.2", their sub-features "1.1.1", and a sub-feature L2 "1.1.1.1".
 *
 * An Item ID is what keeps an item's requirement — and the test cases linked
 * to it — across versions, so it never moves: a new item becomes the last
 * child of its parent, and an ID once given is not given to another item.
 * Siblings are kept in Item ID order.
 */

/** An item as it arrives — from the AI, a sheet or a form — before it is numbered. */
export type RawIaItem = {
  code?: string | null;
  parentCode?: string | null;
  level: IaLevel;
  name: string;
} & Partial<Record<IaTextField, string | null>>;

export const depthOf = (level: IaLevel) => IA_LEVELS.indexOf(level);

/** "Sub-feature L2", "sub feature l2", "SUB_FEATURE_L2" → SUB_FEATURE_L2; null for anything else. */
export function levelFromText(text: string | null | undefined): IaLevel | null {
  const key = (text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  switch (key) {
    case "module":
      return "MODULE";
    case "feature":
      return "FEATURE";
    case "subfeature":
    case "subfeaturel1":
      return "SUB_FEATURE";
    case "subfeaturel2":
    case "subsubfeature":
      return "SUB_FEATURE_L2";
    default:
      return null;
  }
}

const segments = (code: string) => code.split(".").map((part) => Number(part));

/** Item ID order: 1, 1.1, 1.1.1, 1.2, 2, 10 — a parent before its children. */
export function compareCodes(a: string, b: string): number {
  const x = segments(a);
  const y = segments(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  return x.length - y.length;
}

export const parentOf = (code: string): string | null =>
  code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null;

/** Whether `code` is `ancestor` or sits anywhere under it. */
export const isWithin = (code: string, ancestor: string) =>
  code === ancestor || code.startsWith(`${ancestor}.`);

const VALID_CODE = /^[1-9]\d*(\.[1-9]\d*){0,3}$/;

function emptyText(): Record<IaTextField, string> {
  return Object.fromEntries(IA_TEXT_FIELDS.map((field) => [field, ""])) as Record<IaTextField, string>;
}

function cleanText(item: Partial<Record<IaTextField, string | null>>): Record<IaTextField, string> {
  const text = emptyText();
  for (const field of IA_TEXT_FIELDS) text[field] = (item[field] ?? "").replace(/\r\n?/g, "\n").trim();
  return text;
}

/**
 * Move an item to `position` among its siblings (0 for first), the items
 * under it going along. Order is Item ID order, so the siblings swap Item
 * IDs: the same IDs are handed out again in the new order, and `renames`
 * says which item's ID became which. Nothing else about any item changes.
 */
export function moveIaItem(
  items: IaItemDto[],
  code: string,
  position: number,
): { items: IaItemDto[]; renames: Map<string, string> } {
  const item = items.find((entry) => entry.code === code);
  if (!item) return { items, renames: new Map() };
  const siblings = items
    .filter((entry) => entry.parentCode === item.parentCode)
    .sort((a, b) => compareCodes(a.code, b.code));
  const slots = siblings.map((entry) => entry.code);
  const order = siblings.filter((entry) => entry.code !== code);
  order.splice(Math.max(0, Math.min(position, order.length)), 0, item);

  const renames = new Map<string, string>();
  order.forEach((entry, index) => {
    if (entry.code !== slots[index]) renames.set(entry.code, slots[index]!);
  });
  if (renames.size === 0) return { items, renames };

  const rename = (value: string) => renamedCode(value, renames);
  return {
    items: items
      .map((entry) => ({
        ...entry,
        code: rename(entry.code),
        parentCode: entry.parentCode === null ? null : rename(entry.parentCode),
      }))
      .sort((a, b) => compareCodes(a.code, b.code)),
    renames,
  };
}

/** Each code under a renamed item, as `moveIaItem` renamed it. */
export function renamedCode(code: string, renames: Map<string, string>): string {
  for (const [from, to] of renames) {
    if (isWithin(code, from)) return to + code.slice(from.length);
  }
  return code;
}

/** The next free Item ID under `parent`: one past every number used there, now or before. */
export function nextChildCode(parent: string | null, used: Iterable<string>): string {
  const prefix = parent ? `${parent}.` : "";
  const depth = parent ? segments(parent).length + 1 : 1;
  let max = 0;
  for (const code of used) {
    if (!code.startsWith(prefix)) continue;
    const parts = segments(code);
    if (parts.length < depth) continue;
    const n = parts[depth - 1]!;
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${max + 1}`;
}

/**
 * Number a list of items and put each under a parent one level up.
 *
 * - `keep`: the codes of the IA as it stands. An item carrying one of them is
 *   that item, and keeps it.
 * - `reserved`: codes given out before and since dropped (the IA document's
 *   requirements remember them). A new item never takes one: its requirement
 *   would be mistaken for the old one.
 *
 * An item's code stays when it fits where the item sits and is not taken;
 * otherwise it gets the next free number under its parent. Its parent is the
 * one it names (by the code that item arrived with), or else the nearest item
 * one level up above it, as the template does. An item with no possible
 * parent moves up a level. Children follow a parent that was renumbered.
 */
export function normalizeIa(
  items: RawIaItem[],
  options: { keep?: Iterable<string>; reserved?: Iterable<string> } = {},
): IaItemDto[] {
  const keep = new Set(options.keep ?? []);
  const reserved = new Set(options.reserved ?? []);
  const out: IaItemDto[] = [];
  const byCode = new Map<string, IaItemDto>();
  /** The code each item arrived with → the code it got. */
  const renamed = new Map<string, string>();
  /** The last item placed at each depth, for a row that names no parent. */
  const lastAt: (string | null)[] = [null, null, null, null];
  const used = () => [...byCode.keys(), ...reserved, ...keep];

  for (const raw of items) {
    const name = (raw.name ?? "").trim();
    if (!name) continue;
    let depth = Math.max(0, depthOf(raw.level));
    const given = raw.code?.trim() || null;

    // Its parent: the one named, as renumbered, or the one its code implies.
    let parent: string | null = null;
    if (depth > 0) {
      const named = raw.parentCode?.trim() || (given ? parentOf(given) : null);
      const resolved = named ? (renamed.get(named) ?? named) : null;
      const candidate = resolved ? byCode.get(resolved) : undefined;
      if (candidate && depthOf(candidate.level) === depth - 1) parent = candidate.code;
      else parent = lastAt[depth - 1] ?? null;
      // No item one level up yet: sit under the nearest shallower one.
      while (!parent && depth > 0) {
        depth -= 1;
        parent = depth > 0 ? (lastAt[depth - 1] ?? null) : null;
      }
    }

    const prefix = parent ? `${parent}.` : "";
    const fits =
      given !== null &&
      VALID_CODE.test(given) &&
      given.startsWith(prefix) &&
      segments(given).length === depth + 1 &&
      !byCode.has(given) &&
      (keep.has(given) || !reserved.has(given));
    const code = fits ? given : nextChildCode(parent, used());

    const text = cleanText(raw);
    const item: IaItemDto = {
      code,
      parentCode: parent,
      level: IA_LEVELS[depth]!,
      ...text,
      changeType: canonicalChangeType(text.changeType),
      name,
    };
    out.push(item);
    byCode.set(code, item);
    if (given) renamed.set(given, code);
    lastAt[depth] = code;
    for (let deeper = depth + 1; deeper < lastAt.length; deeper++) lastAt[deeper] = null;
  }

  return spellOutIa(out.sort((a, b) => compareCodes(a.code, b.code)));
}

/** "removed", "Bug fix", "Added", "Modified" → the template's own words; anything else as written. */
export function canonicalChangeType(text: string | null | undefined): string {
  const value = (text ?? "").trim();
  const key = value.toLowerCase().replace(/[\s_-]+/g, " ");
  const known = IA_CHANGE_TYPES.find((type) => type.toLowerCase() === key);
  if (known) return known;
  if (/^(added|add|new feature)$/.test(key)) return "New";
  if (/^(changed|modified|update|enhancement|enhanced)$/.test(key)) return "Updated";
  if (/^(deleted|retired|remove)$/.test(key)) return "Removed";
  if (/^(bugfix|fix|fixed|bug)$/.test(key)) return "Bug Fix";
  if (/^(canceled|cancel)$/.test(key)) return "Cancelled";
  return value;
}

/** The template's old shorthand, still read from older sheets. */
const SAME_AS_PARENT = /^\s*(same as (the )?parent|as parent)\s*\.?\s*$/i;
const SAME_SCREEN = /^\s*(same (screen|page|view)|no change)\s*\.?\s*$/i;

/** The screen a path ends on: its last segment that is not an action ("select a payment"). */
function screenAtEnd(path: string): string | null {
  const segments = path.split(">").map((segment) => segment.trim()).filter(Boolean);
  return [...segments].reverse().find((segment) => !/^[a-z][a-z]*\s+\S/.test(segment)) ?? segments.at(-1) ?? null;
}

/**
 * "Same as parent" and "Same screen" spelled out, so a reader of the sheet
 * need not look up another row: a Navigation Path of "Same as parent"
 * becomes the parent's path, and a Next Screen of "Same screen" becomes
 * "Stays on Payment History".
 */
export function spellOutIa(items: IaItemDto[]): IaItemDto[] {
  const paths = new Map<string, string>();
  const ordered = [...items].sort((a, b) => compareCodes(a.code, b.code));
  const spelled = new Map<string, IaItemDto>();
  for (const item of ordered) {
    let navigationPath = item.navigationPath ?? "";
    if (SAME_AS_PARENT.test(navigationPath)) {
      const inherited = item.parentCode ? paths.get(item.parentCode) : undefined;
      if (inherited) navigationPath = inherited;
    }
    if (navigationPath) paths.set(item.code, navigationPath);
    else if (item.parentCode && paths.has(item.parentCode)) paths.set(item.code, paths.get(item.parentCode)!);

    let nextScreen = item.nextScreen ?? "";
    if (SAME_SCREEN.test(nextScreen)) {
      const path = paths.get(item.code);
      const screen = path ? screenAtEnd(path) : null;
      nextScreen = screen ? `Stays on ${screen}` : "Stays on the same screen";
    }
    spelled.set(
      item.code,
      navigationPath === (item.navigationPath ?? "") && nextScreen === (item.nextScreen ?? "")
        ? item
        : { ...item, navigationPath, nextScreen },
    );
  }
  // In the order given.
  return items.map((item) => spelled.get(item.code) ?? item);
}

/**
 * Every item with a Change Type, which the template's Check column needs on
 * every row: one the AI left empty is New when the IA did not have it,
 * otherwise what it was (or Updated, when its text changed).
 */
export function fillChangeTypes(items: IaItemDto[], before: IaItemDto[]): IaItemDto[] {
  const old = new Map(before.map((item) => [item.code, item]));
  return items.map((item) => {
    if (item.changeType?.trim()) return item;
    const was = old.get(item.code);
    if (!was) return { ...item, changeType: "New" };
    const differs = COMPARED.some((field) => field !== "changeType" && (was[field] ?? "") !== (item[field] ?? ""));
    return { ...item, changeType: differs ? "Updated" : was.changeType?.trim() || "New" };
  });
}

const COMPARED = [...IA_TEXT_FIELDS, "level", "parentCode"] as const;

/** How `after` differs from `before`, item by item, in Item ID order. */
export function diffIa(before: IaItemDto[], after: IaItemDto[]): IaChangeDto[] {
  const old = new Map(before.map((item) => [item.code, item]));
  const now = new Set(after.map((item) => item.code));
  const changes: IaChangeDto[] = [];
  for (const item of after) {
    const was = old.get(item.code);
    if (!was) {
      changes.push({ code: item.code, kind: "ADDED", before: null, fields: [] });
      continue;
    }
    const fields = COMPARED.filter((field) => (was[field] ?? "") !== (item[field] ?? ""));
    if (fields.length) changes.push({ code: item.code, kind: "CHANGED", before: was, fields });
  }
  for (const item of before) {
    if (!now.has(item.code)) changes.push({ code: item.code, kind: "REMOVED", before: item, fields: [] });
  }
  return changes.sort((a, b) => compareCodes(a.code, b.code));
}

/**
 * The IA a proposal leaves once QA has rejected some of its changes:
 *
 * - a rejected new item is left out, and so is everything under it;
 * - a rejected change keeps the item as it was;
 * - a rejected removal keeps the item, with the parents it needs.
 */
export function applyIaDecisions(before: IaItemDto[], after: IaItemDto[], reject: Iterable<string>): IaItemDto[] {
  const rejected = new Set(reject);
  if (!rejected.size) return [...after];
  const old = new Map(before.map((item) => [item.code, item]));
  const changes = new Map(diffIa(before, after).map((change) => [change.code, change]));
  const result = new Map(after.map((item) => [item.code, item]));

  for (const code of rejected) {
    const change = changes.get(code);
    if (!change) continue;
    if (change.kind === "ADDED") {
      for (const key of [...result.keys()]) if (isWithin(key, code) && !old.has(key)) result.delete(key);
    } else if (change.kind === "CHANGED") {
      result.set(code, change.before!);
    } else {
      // Back, with any parent the proposal also dropped.
      for (let at: string | null = code; at && !result.has(at); at = parentOf(at)) {
        const was = old.get(at);
        if (was) result.set(at, was);
      }
    }
  }
  // An item whose parent is gone (a rejected new parent) goes with it.
  return [...result.values()]
    .filter((item) => !item.parentCode || result.has(item.parentCode))
    .sort((a, b) => compareCodes(a.code, b.code));
}

/** "Payments > Payment History": the item's name after those of its parents. */
export function iaPath(items: IaItemDto[], code: string): string {
  const byCode = new Map(items.map((item) => [item.code, item]));
  const names: string[] = [];
  for (let at: string | null = code; at; at = byCode.get(at)?.parentCode ?? null) {
    const item = byCode.get(at);
    if (!item) break;
    names.unshift(item.name);
  }
  return names.join(" > ");
}

/** "Module 1: Payments", read back by moduleFromSection and the storyboard. */
export const moduleSection = (module: IaItemDto) => `Module ${module.code}: ${module.name}`;

/** The labelled lines of one field, a multi-line value indented under its label. */
function fieldLines(label: string, value: string): string[] {
  if (!value) return [];
  const [head, ...more] = value.split("\n");
  return [`- ${label}: ${head}`, ...more.map((line) => `  ${line}`)];
}

/**
 * The IA as the text of its document, in the form an uploaded IA template
 * takes (utils/excel-document.ts): a module as a "### Module" heading, every
 * other item as a "Row" of "- Column: value" lines. The storyboard
 * (utils/storyboard.ts) and the requirement reading both read it as such.
 */
export function renderIaText(items: IaItemDto[], header: { project: string; version?: string | null }): string {
  const lines = [
    "## IA",
    "",
    `Product / Project: ${header.project}`,
    ...(header.version ? [`Target Version: ${header.version}`] : []),
    "",
    `Columns: Level, Item ID, Parent ID, ${IA_TEXT_FIELDS.map((field) => IA_FIELD_LABELS[field]).join(", ")}`,
  ];
  let row = 0;
  for (const item of items) {
    row += 1;
    if (item.level === "MODULE") {
      lines.push("", `### ${moduleSection(item)}`);
      if (item.description) lines.push("", item.description);
      continue;
    }
    lines.push(
      "",
      `Row ${row}:`,
      `- Level: ${IA_LEVEL_LABELS[item.level]}`,
      `- Item ID: ${item.code}`,
      `- Parent ID: ${item.parentCode ?? ""}`,
      ...IA_TEXT_FIELDS.flatMap((field) => fieldLines(IA_FIELD_LABELS[field], item[field])),
    );
  }
  return lines.join("\n");
}

/** A requirement as the IA gives it, for requirement.service's reading. */
export type IaRequirement = {
  code: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  openQuestions?: string;
  section?: string;
};

/**
 * One requirement per item below module level, coded by its Item ID, under
 * its module's section. What a tester follows goes into the acceptance
 * criteria: the steps and their expected results, then the rules.
 */
export function iaRequirements(items: IaItemDto[]): IaRequirement[] {
  const removed = removedIaCodes(items);
  const byCode = new Map(items.map((item) => [item.code, item]));
  const moduleOf = (item: IaItemDto) => {
    let at: IaItemDto | undefined = item;
    while (at?.parentCode) at = byCode.get(at.parentCode);
    return at && at.level === "MODULE" ? at : undefined;
  };
  return items
    .filter((item) => item.level !== "MODULE" && !removed.has(item.code))
    .map((item) => {
      const module = moduleOf(item);
      const description = [
        item.description,
        item.navigationPath && `Navigation path: ${item.navigationPath}`,
        item.nextScreen && `Next screen: ${item.nextScreen}`,
        item.userRole && `User role: ${item.userRole}`,
        item.changeType && `Change type: ${item.changeType}`,
        item.priority && `Priority: ${item.priority}`,
      ]
        .filter(Boolean)
        .join("\n");
      const acceptance = [item.steps, item.rules && `Rules and exceptions:\n${item.rules}`]
        .filter(Boolean)
        .join("\n\n");
      return {
        code: item.code,
        title: item.name,
        description: description || undefined,
        acceptanceCriteria: acceptance || undefined,
        openQuestions: item.openQuestions || undefined,
        section: module ? moduleSection(module) : undefined,
      };
    });
}

/**
 * The items this release takes out of the product: Change Type "Removed", and
 * everything under one. They stay in the IA, which records the release, but
 * have nothing left to test, so they get no requirement and no test cases.
 */
export function removedIaCodes(items: IaItemDto[]): Set<string> {
  const removed = new Set<string>();
  const sorted = [...items].sort((a, b) => compareCodes(a.code, b.code));
  for (const item of sorted) {
    const parentRemoved = item.parentCode !== null && removed.has(item.parentCode);
    if (parentRemoved || isRemovedChangeType(item.changeType)) removed.add(item.code);
  }
  return removed;
}

/** Change Type "Removed" or "Cancelled": the item is out of the product. */
export const isRemovedChangeType = (changeType: string | null | undefined) =>
  /^\s*(removed|cancell?ed)\s*$/i.test(changeType ?? "");

/**
 * How a change reads to people: an item whose Change Type became Removed or
 * Cancelled is a removal, though in the IA it is an edit of that one field
 * (and is rejected as one). `items` is the IA after the changes.
 */
export function shownChangeKind(change: IaChangeDto, items: IaItemDto[]): IaChangeDto["kind"] {
  if (change.kind !== "CHANGED" || isRemovedChangeType(change.before?.changeType)) return change.kind;
  const now = items.find((item) => item.code === change.code);
  return now && isRemovedChangeType(now.changeType) ? "REMOVED" : "CHANGED";
}

/** New, changed and removed, as people read them (shownChangeKind). */
export function countChanges(changes: IaChangeDto[], items: IaItemDto[]) {
  const kinds = changes.map((change) => shownChangeKind(change, items));
  const n = (kind: IaChangeDto["kind"]) => kinds.filter((k) => k === kind).length;
  return { added: n("ADDED"), changed: n("CHANGED"), removed: n("REMOVED") };
}

/** "2 modules, 5 features, 3 sub-features". */
export function iaCounts(items: IaItemDto[]): string {
  const count = (levels: IaLevel[]) => items.filter((item) => levels.includes(item.level)).length;
  const part = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return [
    part(count(["MODULE"]), "module"),
    part(count(["FEATURE"]), "feature"),
    part(count(["SUB_FEATURE", "SUB_FEATURE_L2"]), "sub-feature"),
  ].join(", ");
}

/** "3 new, 1 changed, 2 removed", or "no changes". */
export function changeCounts(changes: IaChangeDto[], items: IaItemDto[]): string {
  const { added, changed, removed } = countChanges(changes, items);
  const parts = [added && `${added} new`, changed && `${changed} changed`, removed && `${removed} removed`].filter(
    Boolean,
  );
  return parts.length ? parts.join(", ") : "no changes";
}
