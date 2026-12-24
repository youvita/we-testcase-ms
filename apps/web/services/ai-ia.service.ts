import { z } from "zod";

import { badRequest, conflict, notFound } from "@/lib/api";
import { AiError, askClaude } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import {
  IA_LEVEL_LABELS,
  iaDraftSchema,
  type AiJobDto,
  type IaDraftInput,
  type IaItemDto,
  type IaSourceDto,
  IA_PRIORITIES,
  IA_TEXT_FIELDS,
} from "@wetestcase/dto";
import { readDevRequest } from "@/utils/dev-request";
import { splitDocument } from "@/utils/document-text";
import {
  changeCounts,
  diffIa,
  fillChangeTypes,
  iaCounts,
  isRemovedChangeType,
  isWithin,
  levelFromText,
  normalizeIa,
  type RawIaItem,
} from "@/utils/ia-tree";
import { isConvertedApiSpec } from "@/utils/openapi-markdown";

import { defineJob, enqueueJob } from "./ai-job.service";
import { documentTexts, newestFirst, parseItems } from "./ai-requirements.service";
import { createIaProposal, currentIaItems, reservedIaCodes } from "./ia.service";
import { iaSourceVersions } from "./requirement.service";

/**
 * Draft the project's IA from its PRD and FRD (or any other requirements
 * documents), as a proposal QA reviews on the IA page — nothing is applied.
 *
 * When the project already has an IA, it is the starting point and the AI is
 * shown it: an item it describes again keeps its Item ID, so its requirement
 * and test cases stay with it, and the proposal shows what the new documents
 * add, change and — when they describe the whole product — drop.
 *
 * A long document is read in parts; each part sees the IA as the parts
 * before it left it. PRDs are background when there are FRDs to read, and
 * are read themselves when there are none.
 */

/** Characters of document per call. The reply lists every item in the part, so it is kept short. */
const PART_CHARS = 25_000;
/** Past this, the PRD background is cut short. */
const BACKGROUND_CHARS = 20_000;
/** Past this, the IA so far is listed without steps and rules. */
const FULL_IA_CHARS = 50_000;

const SYSTEM = `You are a senior business analyst and QA lead. You turn product documents (PRDs, FRDs, specs) into the product's information architecture (IA): its modules, features and sub-features, where the user finds each one, what they do there and where they land.
Testers will write black-box test cases from each item, so you never invent screens, steps or rules the documents do not state. Where a document is vague or silent, you say so in openQuestions.
You answer with JSON only.`;

const text = z
  .union([z.string(), z.array(z.string()), z.number(), z.null()])
  .optional()
  .transform((value) => {
    if (value == null) return "";
    if (Array.isArray(value)) return value.map((line) => line.trim()).filter(Boolean).join("\n");
    return String(value).trim();
  });

const code = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((value) => (value == null ? null : String(value).trim() || null));

const replyItemSchema = z
  .object({
    code,
    parentCode: code,
    level: z.string(),
    name: z.string().trim().min(1).max(300),
    changeType: text,
    description: text,
    navigationPath: text,
    steps: text,
    nextScreen: text,
    rules: text,
    userRole: text,
    priority: text,
    openQuestions: text,
  })
  .transform((item, ctx) => {
    const level = levelFromText(item.level);
    if (!level) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "level" });
      return z.NEVER;
    }
    return { ...item, level } satisfies RawIaItem;
  });

function iaListing(items: IaItemDto[]): string {
  if (!items.length) return "The IA is empty: this is its first draft.";
  const line = (item: IaItemDto, full: boolean) =>
    [
      `${item.code} | ${IA_LEVEL_LABELS[item.level]} | ${item.name}`,
      item.navigationPath && `  navigationPath: ${item.navigationPath}`,
      item.nextScreen && `  nextScreen: ${item.nextScreen}`,
      full && item.description && `  description: ${item.description}`,
      full && item.steps && `  steps: ${item.steps.replace(/\n/g, " / ")}`,
      full && item.rules && `  rules: ${item.rules.replace(/\n/g, " / ")}`,
      full && item.userRole && `  userRole: ${item.userRole}`,
      full && item.priority && `  priority: ${item.priority}`,
      full && item.openQuestions && `  openQuestions: ${item.openQuestions.replace(/\n/g, " / ")}`,
    ]
      .filter(Boolean)
      .join("\n");
  const full = items.map((item) => line(item, true)).join("\n");
  const listing = full.length <= FULL_IA_CHARS ? full : items.map((item) => line(item, false)).join("\n");
  return `The IA so far (Item ID | Level | Name):
<ia>
${listing}
</ia>`;
}

function draftPrompt(options: {
  project: string;
  title: string;
  part: number;
  parts: number;
  background?: string;
  ia: IaItemDto[];
  instructions?: string;
  /** A development request from WE-ADP Builder: read into English. */
  devRequest: boolean;
  text: string;
}) {
  const background = options.background
    ? `\nProduct background, from the PRD — for context only (who the users are, their goals and terms). Do not add items only the PRD mentions:\n<product-background>\n${options.background}\n</product-background>\n`
    : "";
  const instructions = options.instructions ? `\nInstructions from QA:\n${options.instructions}\n` : "";
  return `Product: "${options.project}". Document: "${options.title}", part ${options.part} of ${options.parts}.
${background}
${iaListing(options.ia)}
${instructions}
Read the text inside <document> and return the IA items it describes.

Levels: Module (an area of the product, e.g. "Payments") > Feature (a screen or capability, e.g. "Payment History") > Sub-feature (an action or part of a feature, e.g. "Filter by date", "Export") > Sub-feature L2 (only when a sub-feature has parts of its own). One item per thing a tester would test on its own.

Fields — an empty string when the document does not say:
- code: the Item ID. An item already in the IA above keeps its Item ID exactly, even if its name or wording changed. A new item gets the next number under its parent: its last child's number + 1 (a new module: the last module's number + 1), e.g. "1.4" after "1.3". Never renumber an item or give its Item ID to another.
- parentCode: the parent's Item ID; null for a module.
- level: "Module", "Feature", "Sub-feature" or "Sub-feature L2".
- name: short, as the product calls it.
- changeType: always one of "New", "Updated", "Removed", "Bug Fix". "Removed" when the document takes the item out of the product; "Bug Fix" when it corrects behaviour without new scope; "Updated" for an item already in the IA above whose behaviour this text changes; otherwise "New". A module too.
- description: why the business needs it, in one line.
- navigationPath: where the user finds it — the screens on the way, joined with " > ", e.g. "Home > Payments > Payment History". An action between two screens is written in lower case, e.g. "Payment History > select a payment > Payment Details". Always the full path, also for a sub-feature reached the same way as its parent (then repeat the parent's path) — never "Same as parent".
- steps: what the user does and what the system does, numbered, e.g. "1. Tap Filter\\n2. Pick dates\\n3. Tap Apply -> only payments in the range are listed".
- nextScreen: the screen, dialog or message after the last step, e.g. "Payment Details", "Export dialog", "Success toast"; several hops joined with " → ". When the screen does not change: "Stays on " and the screen's name, e.g. "Stays on Payment History" — never "Same screen".
- rules: business rules, limits, field validation, permissions, error and empty states.
- userRole: who uses it, when roles differ.
- priority: "High", "Medium" or "Low" — always, for every feature and sub-feature (a module has none), also for an item already in the IA that has none yet. The document's own priority when it gives one; otherwise judge it by what breaks for the business if the item fails: "High" for sign-in and security, money and billing, losing or exposing data, legal duties, and the main flow most users need; "Low" for cosmetic, optional or rarely used parts; "Medium" for the rest.
- openQuestions: what a tester would need answered — missing messages, unclear limits, contradictions. One per line starting "- ".

Rules:
- Return every item this part describes, new or already in the IA, and the module and feature each one sits under (with their Item IDs), so every item's parent is in the IA or in your answer.
- For an item already in the IA, give only the fields this text changes: what it says differently, or adds. Leave every other field empty — also one this text says the same as the IA above, in other words. Never reword a field, and never add open questions to an item this text does not change. An item this text describes just as the IA has it: give only its code, parentCode, level and name, with every other field empty.
- A module has only its name and, if the document gives one, a description.
- Write in ${options.devRequest ? "English, whatever language the document is in" : "the same language as the document"}.

Answer with JSON only, in exactly this shape:
{"items":[{"code":"","parentCode":null,"level":"","name":"","changeType":"","description":"","navigationPath":"","steps":"","nextScreen":"","rules":"","userRole":"","priority":"","openQuestions":""}]}

<document>
${options.text}
</document>`;
}

/** What the job reads: the documents, split into what is read and what is background. */
async function loadSources(projectId: string, docIds: string[]) {
  const docs = await prisma.requirementDoc.findMany({
    where: { id: { in: docIds }, projectId, iaManaged: false },
    orderBy: { createdAt: "asc" },
    select: { id: true, title: true, kind: true, version: true, content: true },
  });
  const usable = docs.filter((doc) => !isConvertedApiSpec(doc.content));
  const read = usable.some((doc) => doc.kind !== "PRD") ? usable.filter((doc) => doc.kind !== "PRD") : usable;
  const prds = usable.filter((doc) => doc.kind === "PRD" && !read.includes(doc));
  // Newest first, with earlier versions: a PRD's new version may give only a release's changes.
  const background = newestFirst(
    await documentTexts(prds.map((doc) => doc.id), { allVersions: true }),
    BACKGROUND_CHARS,
    "PRD text",
  );
  return {
    read,
    background,
    sources: usable.map((doc): IaSourceDto => ({ docId: doc.id, title: doc.title, version: doc.version })),
  };
}

export async function startIaDraft(projectId: string, user: SessionUser, input: IaDraftInput): Promise<AiJobDto> {
  const options = iaDraftSchema.parse(input);
  const { read } = await loadSources(projectId, options.docIds);
  if (!read.length) {
    throw badRequest("Pick a PRD or FRD of this project. API specs and the IA document itself are not read into the IA.");
  }
  const [waiting, busy] = await Promise.all([
    prisma.iaVersion.findFirst({ where: { projectId, status: "PROPOSED" }, select: { id: true } }),
    prisma.aiJob.findFirst({
      where: { projectId, kind: "DRAFT_IA", status: { in: ["QUEUED", "RUNNING"] } },
      select: { status: true, createdAt: true, createdBy: { select: { name: true } } },
    }),
  ]);
  if (waiting) throw conflict("There is already a proposed IA waiting for review. Apply or discard it first.");
  if (busy) {
    const minutes = Math.max(1, Math.round((Date.now() - busy.createdAt.getTime()) / 60_000));
    throw conflict(
      `The IA is already being drafted: ${busy.createdBy.name} started it ${minutes} minute${minutes === 1 ? "" : "s"} ago` +
        `${busy.status === "QUEUED" ? " (still waiting its turn)" : ""}. Wait for it, or cancel it in the AI jobs list above the tabs.`,
    );
  }

  return enqueueJob({ projectId, kind: "DRAFT_IA", userId: user.id, input: options });
}

/** "high" → "High"; anything else is dropped. */
function canonicalPriority(value: string | undefined): string {
  const found = IA_PRIORITIES.find((option) => option.toLowerCase() === (value ?? "").trim().toLowerCase());
  return found ?? "";
}

/**
 * The priority the AI gives where it is still blank; a module has none.
 * The AI judges one when the document gives none, so it never replaces one
 * already set — by hand, or from an earlier draft.
 */
function fillPriorities(items: IaItemDto[]): IaItemDto[] {
  return items.map((item) => ({ ...item, priority: item.level === "MODULE" ? "" : canonicalPriority(item.priority) }));
}

/**
 * Fill in what the AI left empty from what the item already says. Its
 * Change Type stays as it was unless something else about it changed: an
 * item the documents describe just as before has not been updated.
 */
function merge(existing: IaItemDto, update: RawIaItem, blanksOnly = false): IaItemDto {
  const next = mergeFields(existing, update, blanksOnly);
  const changed = IA_TEXT_FIELDS.some((field) => field !== "changeType" && (next[field] ?? "") !== (existing[field] ?? ""));
  // Taking it out of the product, or bringing it back, is a change of its own.
  const removal = isRemovedChangeType(next.changeType) !== isRemovedChangeType(existing.changeType);
  return changed || removal ? next : { ...next, changeType: existing.changeType };
}

function mergeFields(existing: IaItemDto, update: RawIaItem, blanksOnly = false): IaItemDto {
  const next: IaItemDto = { ...existing };
  for (const [field, value] of Object.entries(update)) {
    if (field === "code" || field === "parentCode" || field === "level") continue;
    // Text the IA already took in cannot have changed anything: it only fills gaps.
    if (blanksOnly && ((existing as Record<string, unknown>)[field] ?? "") !== "") continue;
    if (field === "priority" && canonicalPriority(existing.priority)) continue;
    if (typeof value === "string" && value.trim()) (next as Record<string, string>)[field] = value.trim();
  }
  return next;
}

// Started over after a restart: it begins again from the IA as it stands.
defineJob("DRAFT_IA", async (job) => {
  const input = iaDraftSchema.parse(job.input);
  const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { name: true } });
  if (!project) throw notFound("Project");
  const { read, background, sources } = await loadSources(job.projectId, input.docIds);
  if (!read.length) throw badRequest("The documents to draft the IA from no longer exist.");

  return async ({ jobId, token, progress, throwIfCancelled, signal }) => {
    // A document whose text the IA was already generated from: the same words again, so it only fills gaps.
    const versionsOf = await iaSourceVersions(job.projectId);
    const takenIn = new Set(
      (await documentTexts([...versionsOf.keys()], { versionsOf })).map((text) => text.content),
    );
    const parts = read.flatMap((doc) =>
      splitDocument(doc.content, PART_CHARS).map((part) => ({
        title: doc.title,
        text: part,
        devRequest: readDevRequest(doc.content) !== null,
        blanksOnly: takenIn.has(doc.content.trim()),
      })),
    );
    await progress(0, parts.length);

    const current = await currentIaItems(job.projectId);
    const reserved = await reservedIaCodes(job.projectId);
    let working = current;
    /** Codes the documents described: kept even when removing what they do not mention. */
    const seen = new Set<string>();

    for (const [index, part] of parts.entries()) {
      const reply = await askClaude({
        token,
        signal,
        model: input.model,
        maxTokens: 32_000,
        system: SYSTEM,
        prompt: draftPrompt({
          project: project.name,
          title: part.title,
          part: index + 1,
          parts: parts.length,
          background,
          ia: working,
          instructions: input.instructions,
          devRequest: part.devRequest,
          text: part.text,
        }),
      });
      const items = parseItems(reply, "items", replyItemSchema);

      const byCode = new Map(working.map((item) => [item.code, item]));
      const updated = new Set<string>();
      const added: RawIaItem[] = [];
      for (const item of items) {
        const existing = item.code ? byCode.get(item.code) : undefined;
        if (existing && !updated.has(existing.code)) {
          byCode.set(existing.code, merge(existing, item, part.blanksOnly));
          updated.add(existing.code);
        } else {
          added.push(item);
        }
      }
      const before = new Set(byCode.keys());
      working = normalizeIa([...byCode.values(), ...added], { keep: before, reserved });
      for (const item of working) if (updated.has(item.code) || !before.has(item.code)) seen.add(item.code);
      await progress(index + 1, parts.length);
    }

    if (input.removeUnmentioned && current.length) {
      // An item stays when it, or anything under it, was described.
      const described = [...seen];
      working = working.filter((item) => described.some((code) => isWithin(code, item.code)));
    }
    if (!working.length) throw new AiError("The AI found no screens or features to put in the IA.");
    // The sheet's Check column needs one on every row.
    working = fillPriorities(fillChangeTypes(working, current));

    throwIfCancelled();
    const changes = diffIa(current, working);
    const summary = `${iaCounts(working)} — ${changeCounts(changes, working)}`;
    await createIaProposal(job.projectId, job.createdById, {
      origin: "AI",
      items: working,
      sources,
      summary,
      jobId,
    });
    return `IA drafted: ${summary}. Review it on the IA page.`;
  };
});
