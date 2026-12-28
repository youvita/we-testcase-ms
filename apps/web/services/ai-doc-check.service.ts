import { createHash } from "node:crypto";

import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { AiError, parseJsonReply } from "@/lib/claude";
import { needsTest, plannedCoverage, type StoredMatch, type StoredPoint } from "@/utils/doc-coverage";
import { splitDocument } from "@/utils/document-text";
import type { ImpactText, Platform } from "@wetestcase/dto";

import type { LatestCoverage } from "./doc-coverage.service";

/**
 * What the two checks of a document against the project's test cases share:
 * "Check impact" (ai-impact.service.ts), which also works out the coverage as
 * it reads the cases, and "Test coverage" checked on its own again
 * (ai-coverage.service.ts).
 */

export type Ask = (prompt: string) => Promise<string>;

/** Per AI call: cases go in whole, so none is judged on half its steps. */
const BATCH_CASES = 20;
const BATCH_CHARS = 40_000;

/**
 * Documents name code — an animation, a colour token, a file — that no manual
 * case should mention, so it must not count as something left untested.
 */
export const VISIBLE_ONLY = `Judge only what a tester sees or gets in the running product. Names from code (animations, CSS classes, design tokens, components, files, functions, database fields) are how it is built, not something to test`;

/** Characters of document per call when listing its points. */
const PART_CHARS = 40_000;
/** Characters of test cases per call when judging whether partial ones add up. */
const TOGETHER_CHARS = 40_000;

export const caseSelect = {
  id: true,
  tcId: true,
  title: true,
  subModule: true,
  preconditions: true,
  steps: true,
  expectedResult: true,
  module: { select: { name: true } },
} satisfies Prisma.TestCaseSelect;

export type CaseRow = Prisma.TestCaseGetPayload<{ select: typeof caseSelect }>;

const FIELDS = ["title", "preconditions", "steps", "expectedResult"] as const;

export const textOf = (row: Pick<CaseRow, (typeof FIELDS)[number]>): ImpactText => ({
  title: row.title.trim(),
  preconditions: (row.preconditions ?? "").trim(),
  steps: (row.steps ?? "").trim(),
  expectedResult: (row.expectedResult ?? "").trim(),
});

export const sameText = (a: ImpactText, b: ImpactText) => FIELDS.every((field) => a[field] === b[field]);

export const placeOf = (module: string, subModule: string | null) => (subModule ? `${module} › ${subModule}` : module);

export function casesListing(cases: CaseRow[]) {
  return cases
    .map((row) => {
      const text = textOf(row);
      return `=== ${row.tcId} | ${text.title}
Listed under: ${placeOf(row.module.name, row.subModule)}
Preconditions:
${text.preconditions || "(none)"}
Steps:
${text.steps || "(none)"}
Expected result:
${text.expectedResult || "(none)"}`;
    })
    .join("\n\n");
}

/**
 * The reply's list. One entry that cannot be read fails the check: leaving it
 * out would tell QA a case was fine when the AI said it was not.
 */
export function readList<T>(reply: string, key: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): T[] {
  const list = (parseJsonReply(reply) as Record<string, unknown>)[key];
  const parsed = z.array(schema).safeParse(list);
  if (!parsed.success) {
    throw new AiError("Part of the AI's answer could not be read, so the check is incomplete. Try again.");
  }
  return parsed.data;
}

/** Times one answer is asked for before the check gives up. */
const ANSWER_ATTEMPTS = 3;

/**
 * Ask, and again when the answer cannot be read. A check of
 * hundreds of cases is dozens of answers, and one with a stray quote mark in
 * it should not throw the others away. A request that itself fails is not
 * repeated: the bridge or the subscription is the problem then.
 */
export async function askForAnswer<T>(ask: Ask, prompt: string, read: (reply: string) => T): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const reply = await ask(
      attempt === 1
        ? prompt
        : `${prompt}

An earlier answer to this could not be read. Give the whole answer as one valid JSON object of exactly that shape, with nothing left out: inside strings write \\" for a quote mark and \\n for a line break.`,
    );
    try {
      return read(reply);
    } catch (error) {
      if (!(error instanceof AiError) || attempt >= ANSWER_ATTEMPTS) throw error;
      console.warn(`[ai-check] unreadable answer, attempt ${attempt}: ${error.message}`);
    }
  }
}

/** Ask for one list. */
export function askForList<T>(
  ask: Ask,
  prompt: string,
  key: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  /** False when the list, though readable, leaves something out. */
  complete: (list: T[]) => boolean = () => true,
): Promise<T[]> {
  return askForAnswer(ask, prompt, (reply) => {
    const list = readList(reply, key, schema);
    if (!complete(list)) throw new AiError("The AI's answer left something out, so the check is incomplete. Try again.");
    return list;
  });
}

export function batchCases(cases: CaseRow[]): CaseRow[][] {
  const batches: CaseRow[][] = [];
  let chars = 0;
  for (const row of cases) {
    const size = casesListing([row]).length;
    const last = batches.at(-1);
    if (!last || last.length >= BATCH_CASES || chars + size > BATCH_CHARS) {
      batches.push([row]);
      chars = size;
    } else {
      last.push(row);
      chars += size;
    }
  }
  return batches;
}

function pointsPrompt(options: { title: string; part: string; english: boolean; earlier: string[] }) {
  return `${options.earlier.length ? "A part of the document" : "The document"} "${options.title}":
<document>
${options.part}
</document>
${
  options.earlier.length
    ? `
Points already listed from its earlier parts, not to be repeated:
${options.earlier.map((text) => `- ${text}`).join("\n")}
`
    : ""
}
List every point this makes that a tester can check in the running product: each rule, value, limit, message, state, permission, and what a screen or API shows or does.

Rules:
- One point is one behaviour. Keep together the values of one rule; split behaviours that could pass or fail apart.
- State each point once, even when the document repeats it, as completion conditions often do.
- ${VISIBLE_ONLY}: put the visible effect in the point and leave the name out. "Bars use the fade-pulse animation and the muted colour token" is the point "The bars pulse while loading". Where nothing visible is left, or only that something matches what the code already has, there is no point to list. An API's own paths, fields and codes are visible to whoever tests the API, so they stay.
- Leave out background, goals, what is out of scope and open questions.
- text: the point in one short sentence with its exact visible values, in ${options.english ? "English" : "the document's language"}.
- quote: the document's own words for it, copied exactly from one place, at most 300 characters. Escape its quote marks and line breaks for JSON.
- section: the document's own number or heading it is under; "" when there is none.
An empty list is right when nothing here can be tested.

Answer with JSON only, in exactly this shape:
{"points":[{"section":"","text":"","quote":""}]}`;
}

export const pointLines = (points: StoredPoint[]) =>
  points.map((point) => `${point.id}: ${point.text}${point.quote ? `\n    "${point.quote}"` : ""}`).join("\n");

/** The document's testable points, in order, with no cases yet. */
export async function listPoints(
  ask: Ask,
  doc: { title: string; content: string; devRequest: boolean },
  step: () => Promise<void>,
): Promise<StoredPoint[]> {
  const source = plain(doc.content);
  const points: StoredPoint[] = [];
  for (const part of splitDocument(doc.content, PART_CHARS)) {
    const prompt = pointsPrompt({
      title: doc.title,
      part,
      english: doc.devRequest,
      earlier: points.map((point) => point.text),
    });
    for (const found of await askForList(ask, prompt, "points", pointSchema)) {
      const quoted = plain(found.quote);
      points.push({
        id: `P${points.length + 1}`,
        section: found.section || null,
        text: found.text,
        // Shown as the document's words, so only when they are.
        quote: quoted && source.includes(quoted) ? found.quote : null,
        matches: [],
        together: null,
      });
    }
    await step();
  }
  return points;
}

/** How many calls listPoints makes. */
export const pointCalls = (content: string) => splitDocument(content, PART_CHARS).length;

function togetherPrompt(title: string, points: StoredPoint[], cases: CaseRow[], casesOf: (point: StoredPoint) => CaseRow[]) {
  return `What the document "${title}" asks for, by id. No single test case checks all of any of these points, but several check a part:
<points>
${points
  .map(
    (point) =>
      `${pointLines([point])}\n    checked in part by: ${casesOf(point).map((row) => row.tcId).join(", ")}`,
  )
  .join("\n")}
</points>

The test cases:
<cases>
${casesListing(cases)}
</cases>

For every point: do the cases named under it, taken together, check everything it says?
${VISIBLE_ONLY}: such a name is never what is missing.
- full: true or false.
- missing: when false, what none of them checks, in a few words; "" when true.

Answer with JSON only, in exactly this shape:
{"points":[{"point":"P1","full":false,"missing":""}]}`;
}

const text = (max: number) =>
  z
    .union([z.string(), z.number()])
    .nullish()
    .transform((value) => String(value ?? "").trim().slice(0, max));

const pointSchema = z.object({
  section: text(200),
  text: z.string().trim().min(1).transform((value) => value.slice(0, 1000)),
  quote: text(1000),
});
const idSchema = z.string().transform((value) => value.trim().toUpperCase());
export const matchSchema = z.object({
  point: idSchema,
  tcId: z.union([z.string(), z.number()]).transform((value) => String(value).trim().toLowerCase()),
  covers: z.enum(["FULL", "PART"]),
  missing: text(500),
});
const togetherSchema = z.object({ point: idSchema, full: z.boolean(), missing: text(500) });

/** Spacing and Markdown marks aside, as the AI may copy without them. */
const plain = (value: string) => value.replace(/[\s*_`|#>\\]+/g, "").toLowerCase();

export const hashOf = (row: Parameters<typeof textOf>[0]) => createHash("sha256").update(JSON.stringify(textOf(row))).digest("hex").slice(0, 16);

/** Points whose cases fit in one call together. A point with more goes alone. */
function batchPoints(points: StoredPoint[], casesOf: (point: StoredPoint) => CaseRow[]) {
  const batches: { points: StoredPoint[]; cases: Map<string, CaseRow>; chars: number }[] = [];
  for (const point of points) {
    const last = batches.at(-1);
    const rows = casesOf(point);
    const size = (list: CaseRow[]) => list.reduce((sum, row) => sum + casesListing([row]).length, 0);
    const extra = size(rows.filter((row) => !last?.cases.has(row.id)));
    if (last && last.chars + extra <= TOGETHER_CHARS) {
      last.points.push(point);
      last.chars += extra;
      rows.forEach((row) => last.cases.set(row.id, row));
    } else {
      batches.push({ points: [point], cases: new Map(rows.map((row) => [row.id, row])), chars: size(rows) });
    }
  }
  return batches;
}

/** For points no case checks alone: whether their cases do together. By point id. */
export async function judgeTogether(
  ask: Ask,
  title: string,
  points: StoredPoint[],
  casesOf: (point: StoredPoint) => CaseRow[],
): Promise<Map<string, { full: boolean; missing: string }>> {
  const verdicts = new Map<string, { full: boolean; missing: string }>();
  for (const batch of batchPoints(points, casesOf)) {
    const prompt = togetherPrompt(title, batch.points, [...batch.cases.values()], casesOf);
    const list = await askForList(ask, prompt, "points", togetherSchema, (answers) =>
      batch.points.every((point) => answers.some((answer) => answer.point === point.id)),
    );
    for (const found of list) verdicts.set(found.point, { full: found.full, missing: found.full ? "" : found.missing });
  }
  return verdicts;
}

/** What a new check keeps of the last one. */
export type Kept = {
  /** The same points in the same words, with the matches that still hold. */
  points: StoredPoint[];
  /** Cases whose text was judged against these points already. */
  judged: Set<string>;
  /** As StoredCoverage.read, of those cases. */
  read: Record<string, string[]>;
  /** Points whose existing cases are no longer those `together` was judged on. */
  regrouped: Set<string>;
};

/**
 * The answers of the last check that still hold. The AI words the points
 * differently each time and wavers between "part of it" and "not at all", so
 * a check started over would move the result about with nothing changed. Same
 * document and same case text: same answer. Null when the document changed.
 *
 * With `waiting`, matches that wait for a suggestion or draft stay, tied to it.
 */
export function keepAnswers(
  last: LatestCoverage | undefined,
  docVersion: number,
  cases: (CaseRow & { updatedAt: Date })[],
  options: { waiting: boolean },
): Kept | null {
  if (!last || last.docVersion !== docVersion || last.points.length === 0) return null;
  const hashes = new Map(cases.map((row) => [row.id, hashOf(row)]));

  const kept: Kept = { points: [], judged: new Set(), read: {}, regrouped: new Set() };
  for (const row of cases) {
    const before = last.read?.[row.id];
    // Older checks did not say what they read; a case untouched since was in it.
    if (before ? before.includes(hashes.get(row.id)!) : !last.read && row.updatedAt < new Date(last.readAt)) {
      kept.judged.add(row.id);
      kept.read[row.id] = [...new Set([...(before ?? []), hashes.get(row.id)!])];
    }
  }

  for (const { matches, ...point } of last.points) {
    let allNewMade = true;
    let dropped = false;
    const next = matches.flatMap(({ counts, waiting, ...match }): StoredMatch[] => {
      const { suggestion, ...plainMatch } = match;
      const item = suggestion && last.items.get(suggestion.itemId);
      if (waiting) {
        if (suggestion!.isNew) allNewMade = false;
        const unedited = suggestion!.isNew || (item?.before && hashes.get(match.testCaseId) === hashOf(item.before));
        if (options.waiting && unedited) return [match];
      } else if (counts && hashes.get(match.testCaseId) === match.textHash) {
        // An update not decided yet still replaces this text.
        return options.waiting && suggestion && !suggestion.isNew && item?.after && !item.decision
          ? [{ ...match, textHash: hashOf(item.after) }]
          : [plainMatch];
      }
      if (suggestion?.isNew) allNewMade = false;
      else dropped = true;
      return [];
    });
    const hadNew = matches.some((match) => match.suggestion?.isNew);
    const newLeft = next.some((match) => match.suggestion?.isNew);
    const joined = hadNew && allNewMade && !dropped;
    if (dropped || (hadNew && !joined && matches.some((match) => match.suggestion?.isNew && match.counts))) {
      kept.regrouped.add(point.id);
    }
    kept.points.push({
      ...point,
      matches: next,
      together: joined ? (point.withNew ?? point.together) : point.together,
      withNew: newLeft && !dropped ? point.withNew : null,
    });
  }
  return kept;
}

/** Add a newly read case's match. Parts that added up already still do. */
export function addMatch(point: StoredPoint, match: StoredMatch, regrouped: Set<string>) {
  point.matches.push(match);
  if (!match.suggestion?.isNew && !point.together?.full) regrouped.add(point.id);
}

/** Judge whether partial cases add up, for the points where that is not known yet. */
export async function judgeParts(
  ask: Ask,
  title: string,
  points: StoredPoint[],
  regrouped: Set<string>,
  rowOf: (testCaseId: string) => CaseRow,
) {
  const existing = (point: StoredPoint) => point.matches.filter((match) => !match.suggestion?.isNew);
  const open: StoredPoint[] = [];
  for (const point of points) {
    const matches = existing(point);
    if (matches.length < 2 || matches.some((match) => match.full)) {
      if (regrouped.has(point.id)) point.together = point.withNew = null;
    } else if (!point.together || regrouped.has(point.id)) open.push(point);
  }
  const verdicts = await judgeTogether(ask, title, open, (point) => existing(point).map((match) => rowOf(match.testCaseId)));
  for (const point of open) {
    point.together = verdicts.get(point.id)!;
    point.withNew = null;
  }
}

/** Points per call of the second look, and characters of test cases to go with them. */
const LOOK_POINTS = 30;
const LOOK_CHARS = 60_000;

function lookPrompt(title: string, points: StoredPoint[], cases: CaseRow[], platforms: Platform[]) {
  return `Second look. A first reading of the test cases found none that fully checks these points of the document "${title}". It goes case by case and point by point, so it misses a rule that is checked by its outcome, and it cannot say that a point is nothing for a tester. Decide each point.

<points>
${pointLines(points)}
</points>

The test cases about this document:
<cases>
${cases.length ? casesListing(cases) : "(none)"}
</cases>

QA tests this product on: ${platforms.join(", ")}.

For every point, the first verdict that is true:
1. "COVERED": were the point wrong in the product, at least one of these cases would fail. Name the cases that would.
   - A case counts when its expected result could not come out if the point were wrong, even when it never names the rule. An expected amount that is only right under a formula checks the formula; one that would also come out without the rule does not.
   - Exact values in a few representative rows (first, next, last) check a rule for every row. Several cases may check it together.
   - Being about the same screen or feature is not enough. If you cannot say which expected result would be different, it is not covered.
2. "DEVELOPER": nothing a tester does or sees on ${platforms.join(" or ")} would show whether it is true. It says how the code is built, such as which class passes, stores or recalculates a value${platforms.includes("API") ? "" : ", or names a field of an API response, which nobody tests here"}. If any part of it can be seen in the product, this is not the verdict.
3. "TEST": otherwise. When in doubt, this one: a test too many costs less than something nobody tested.

- tcIds: for COVERED, the cases, exactly as listed; else [].
- why: one short sentence in plain words. For COVERED, which expected result would be different. For DEVELOPER, why a tester cannot see it.

Answer with JSON only, in exactly this shape:
{"looks":[{"point":"P1","why":"","verdict":"COVERED","tcIds":[""]}]}`;
}

const lookSchema = z.object({
  point: idSchema,
  why: text(500),
  verdict: z.enum(["COVERED", "DEVELOPER", "TEST"]),
  tcIds: z
    .array(z.union([z.string(), z.number()]))
    .nullish()
    .transform((list) => (list ?? []).map((tcId) => String(tcId).trim().toLowerCase())),
});

/**
 * Decides the points no case covers yet, so QA does not have to: covered after
 * all, nothing for a tester, or a test to write. It reads the cases that check
 * something of this document, all at once. A point is looked at once, and
 * again only when one of those cases is new or edited.
 */
export async function secondLook(
  ask: Ask,
  title: string,
  points: StoredPoint[],
  options: {
    platforms: Platform[];
    rowOf: (testCaseId: string) => CaseRow;
    /** Read anew by this check. */
    changed: (testCaseId: string) => boolean;
    regrouped: Set<string>;
  },
) {
  /** How each case is matched, for a new match on it: one with a suggestion waits for that. */
  const matchOf = new Map<string, StoredMatch>();
  for (const match of points.flatMap((point) => point.matches)) {
    if (!match.suggestion?.isNew && (!matchOf.has(match.testCaseId) || match.suggestion)) matchOf.set(match.testCaseId, match);
  }
  const anyChanged = [...matchOf.keys()].some(options.changed);
  const open = points.filter(
    (point) =>
      needsTest(plannedCoverage(point).status) && (!point.looked || anyChanged || options.regrouped.has(point.id)),
  );

  for (let start = 0; start < open.length; start += LOOK_POINTS) {
    const batch = open.slice(start, start + LOOK_POINTS);
    // The cases that check a part of these first, as many as fit.
    const own = batch.flatMap((point) => point.matches.map((match) => match.testCaseId));
    const cases: CaseRow[] = [];
    let chars = 0;
    for (const id of new Set([...own, ...matchOf.keys()])) {
      if (!matchOf.has(id)) continue;
      const row = options.rowOf(id);
      chars += casesListing([row]).length;
      if (cases.length > 0 && chars > LOOK_CHARS) break;
      cases.push(row);
    }
    const byTcId = new Map(cases.map((row) => [row.tcId.toLowerCase(), row]));

    const looks = await askForList(ask, lookPrompt(title, batch, cases, options.platforms), "looks", lookSchema, (list) =>
      batch.every((point) => list.some((look) => look.point === point.id)),
    );
    for (const point of batch) {
      const look = looks.find((one) => one.point === point.id)!;
      point.looked = true;
      if (look.verdict === "DEVELOPER") point.developerOnly = look.why || "It is about how the code is built.";
      const checkedBy = [...new Set(look.tcIds.flatMap((tcId) => byTcId.get(tcId) ?? []))];
      if (look.verdict !== "COVERED" || checkedBy.length === 0) continue;
      for (const row of checkedBy) {
        const { textHash, suggestion } = matchOf.get(row.id)!;
        let match = point.matches.find((one) => one.testCaseId === row.id);
        if (!match) {
          match = { testCaseId: row.id, textHash, full: false, missing: "", ...(suggestion ? { suggestion } : {}) };
          point.matches.push(match);
        }
        // Judged by the suggested text, so it holds only once that is accepted.
        if (match.suggestion) match.suggestion = { ...match.suggestion, beforeHash: null };
        if (checkedBy.length === 1) Object.assign(match, { full: true, missing: "" });
      }
      point.together = checkedBy.length > 1 ? { full: true, missing: "" } : null;
      point.withNew = null;
    }
  }
}
