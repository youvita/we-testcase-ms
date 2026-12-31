import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { badRequest, notFound } from "@/lib/api";
import { AiError, askClaude, parseJsonReply } from "@/lib/claude";
import { apiSpecIdentifier, isConvertedApiSpec } from "@/utils/openapi-markdown";
import { readDevRequest } from "@/utils/dev-request";
import { iaPlacement } from "@/utils/ia-placement";
import { splitOpenQuestions } from "@/utils/open-questions";
import type { SessionUser } from "@/lib/session";
import {
  PRIORITIES,
  CASE_POLARITIES,
  TEST_TYPES,
  splitNegativeType,
  type AiJobDto,
  type AiModel,
  type GenerateTestCasesInput,
  type GenerationDepth,
  type Platform,
  type RequirementSnapshot,
} from "@wetestcase/dto";
import { splitDocument } from "@/utils/document-text";

import { cleanGenerated } from "./clean-case-text.service";
import { telegramRequirementsToVerify } from "./telegram.service";
import { defineJob, enqueueJob } from "./ai-job.service";
import { currentIaItems } from "./ia.service";
import { resolveProjectPlatform } from "./project.service";
import {
  assertNotIaSource,
  iaSourceVersions,
  startRequirementReading,
  type ExtractedRequirement,
} from "./requirement.service";

/**
 * The AI work on requirements: read a PRD/FRD into requirements, and write
 * test cases for requirements. Both run as background jobs on the subscription
 * of whoever started them (see ai-job.service.ts).
 *
 * Black-box throughout: the model sees the documents and the project's own
 * data, never source code, and it is told to flag gaps rather than fill them
 * with guesses. Nothing it writes becomes a test case until QA accepts it.
 */

// ---------------------------------------------------------------------------
// Reply parsing — lenient on shape, strict on what gets stored
// ---------------------------------------------------------------------------

/**
 * A code may arrive as a number ("3.2" read as 3.2). Not `z.coerce.string()`:
 * that turns a missing code into the string "undefined".
 */
const codeText = z
  .union([z.string(), z.number()])
  .transform((value) => String(value).trim())
  .pipe(z.string().min(1).max(60));

/** Lists arrive as arrays or as text; store them as "- item" lines. */
const textOrList = z
  .union([z.string(), z.array(z.string()), z.null()])
  .optional()
  .transform((value) => {
    if (value == null) return undefined;
    const text = Array.isArray(value)
      ? value
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => (line.startsWith("- ") ? line : `- ${line}`))
          .join("\n")
      : value.trim();
    return text || undefined;
  });

const extractedRequirementSchema = z.object({
  code: codeText,
  title: z.string().trim().min(1).max(500),
  description: textOrList,
  acceptanceCriteria: textOrList,
  openQuestions: textOrList,
  section: textOrList,
});

/** What a generated case's label means; also how existing cases are labelled. */
export const POLARITY_MEANING = `- POSITIVE: the user or system does something allowed, and it works. "Sign in with a valid password succeeds", "Create a customer".
- NEGATIVE: something wrong, missing or not allowed is tried, and it is refused or handled. "Sign in with a wrong password shows an error", "A user without the permission cannot approve".`;

export const POLARITY_RULE = `polarity: "NEGATIVE" when the case tries something wrong, missing or not allowed and checks that it is refused or handled; "POSITIVE" when something allowed is done and works. Every case has one, whatever its testType.`;

export const draftReplySchema = z.preprocess(splitNegativeType, z.object({
  // Drop a bad entry, not the whole list.
  requirementCodes: z
    .array(z.unknown())
    .catch([])
    .transform((codes) =>
      codes.flatMap((code) => {
        const parsed = codeText.safeParse(code);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
  module: z.string().trim().min(1).max(120).catch("General"),
  subModule: z
    .string()
    .trim()
    .max(120)
    .nullish()
    .catch(null)
    .transform((value) => value || null),
  title: z.string().trim().min(3).max(500),
  preconditions: textOrList,
  steps: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((value) =>
      Array.isArray(value)
        ? value
            .map((step) => step.trim().replace(/^\d+[.)]\s*/, ""))
            .filter(Boolean)
            .map((step, index) => `${index + 1}. ${step}`)
            .join("\n")
        : value?.trim() || undefined,
    ),
  expectedResult: textOrList,
  openQuestions: textOrList,
  testType: z.enum(TEST_TYPES).catch("FUNCTIONAL"),
  polarity: z.enum(CASE_POLARITIES).nullable().catch(null),
  priority: z.enum(PRIORITIES).catch("MEDIUM"),
})
  // The prompts ask for gaps in openQuestions; a marker left in the text
  // anyway is moved there.
  .transform(splitOpenQuestions));

/** Keep the items that parse; one malformed entry should not sink a batch. */
export function parseItems<T>(
  reply: string,
  key: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): T[] {
  const json = parseJsonReply(reply) as Record<string, unknown>;
  const list = json[key];
  if (!Array.isArray(list)) {
    throw new AiError(`The AI's answer had no "${key}" list.`);
  }
  return list.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

// ---------------------------------------------------------------------------
// Requirement extraction
// ---------------------------------------------------------------------------

/**
 * Characters of document per call. Well inside the context window; the limit
 * that matters is the reply, which has to list every requirement in the part.
 */
const EXTRACT_PART_CHARS = 40_000;

const EXTRACT_SYSTEM = `You are a senior QA analyst preparing black-box tests. You read product documents (PRDs, FRDs, specs) and list the testable requirements in them.
You never invent behaviour the document does not state. Where the document is vague, incomplete or contradicts itself, you record that as an open question instead of guessing.
You answer with JSON only.`;

/** Past this, the earlier requirements are listed by code and title only. */
const PREVIOUS_FULL_CHARS = 60_000;

/**
 * The requirements an earlier reading found, so the AI gives the same
 * requirement the same code — without it, a document with no identifiers of
 * its own gets new made-up codes every time — and copies text the document
 * has not changed, so wording alone does not show up as a change.
 */
function previousRequirementsBlock(previous: RequirementSnapshot[]): string {
  if (!previous.length) return "";
  const full = previous.map((req) =>
    [
      `${req.code}: ${req.title}`,
      req.description ? `  description: ${req.description}` : null,
      req.acceptanceCriteria ? `  acceptanceCriteria: ${req.acceptanceCriteria}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
  const listing =
    full.join("\n").length <= PREVIOUS_FULL_CHARS
      ? full.join("\n")
      : previous.map((req) => `${req.code}: ${req.title}`).join("\n");
  return `
This document was read before. These are the requirements found then:
<previous-requirements>
${listing}
</previous-requirements>
- A requirement that is still in the text keeps its code above, even if its wording, numbering or section changed. Only a behaviour that is new gets a new code, and never one listed above.
- Where the document still says the same thing, repeat that requirement's title, description and acceptance criteria exactly as listed. Change them only where the document's text changed.
- Do not list a requirement above that this part of the text does not contain.
`;
}

/**
 * A development request lists what to change in the code (class and field
 * names), and what a tester can check apart from it, as completion conditions.
 */
const DEV_REQUEST_RULES = `- This is a development request for one change, from WE-ADP Builder. Its requirements often name code (classes, parameters, fields) no tester sees. List the behaviour they lead to instead, and leave out a requirement that is only about code.
- Its completion conditions ("Completion conditions" / "완료 조건", or listed under "Constraints and notes" / "제약 및 참고") are the acceptance criteria: put each under the requirement it checks, with its values. One no listed requirement fits is a requirement of its own.
- code: the number of the requirement the behaviour comes from — "FR-01" as written, and "FR-01" also for row 1 of a numbered table. For a completion condition of its own: "AC-01", "AC-02"….
- Skip how the request is sent, received and returned (delivery details, what to return after development, file structures).
- Write in English, whatever language the document is in, the section included. Keep on-screen text (labels, messages) as the product shows it.
- openQuestions: also say what the change leaves open for a case it does not mention, only when the text itself raises it.
`;

function extractPrompt(options: {
  title: string;
  kind: string;
  part: number;
  parts: number;
  takenCodes: string[];
  previous: RequirementSnapshot[];
  /** A development request from WE-ADP Builder. */
  devRequest: boolean;
  text: string;
}) {
  const taken = options.takenCodes.length
    ? `Codes already used by earlier parts (do not reuse them): ${options.takenCodes.slice(-300).join(", ")}\n`
    : "";
  return `Document: "${options.title}" (${options.kind}), part ${options.part} of ${options.parts}.
${taken}${previousRequirementsBlock(options.previous)}
Extract every testable requirement from the text inside <document>.

Rules:
- One requirement = one behaviour a tester can verify from outside the system (UI or API), without source code.
- code: the document's own identifier when it has one (e.g. "FR-012", "3.2.1", "US-04"). When it has none, make a short one from the section, e.g. "LOGIN-01". Codes must be unique.
- title: one short line naming the behaviour, e.g. "User can reset password by email link".
- description: what the system must do, in the document's terms. Keep concrete values — limits, formats, messages, roles.
- acceptanceCriteria: verifiable conditions, one per line starting "- ". Take them from the document; add only ones the text plainly implies.
- openQuestions: what a tester would need answered — missing error messages, unclear limits, undefined roles, contradictions. One per line starting "- ". Leave empty when there are none.
- section: the heading the requirement sits under.
- Skip what is not testable: background, goals, glossary, revision history, roadmap.
${options.devRequest ? DEV_REQUEST_RULES : "- Write in the same language as the document.\n"}- An API reference, with one "###" section per operation and an "Identifier:" line in each: one requirement per operation. Its code is the Identifier exactly as written (e.g. "GET /pets/{petId}"); its title says what the operation does; its description names the endpoint, the authentication and the request fields that matter; its acceptanceCriteria list each documented response — status code and the fields or rule it checks — and the request constraints (required fields, enums, limits) a tester should violate on purpose; its section is the "##" group. Do not merge operations or split one.

Answer with JSON only, in exactly this shape:
{"requirements":[{"code":"","title":"","description":"","acceptanceCriteria":"","openQuestions":"","section":""}]}

<document>
${options.text}
</document>`;
}

export async function startExtraction(
  docId: string,
  user: SessionUser,
): Promise<AiJobDto> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { id: true, projectId: true, title: true, kind: true, content: true, iaManaged: true },
  });
  if (!doc) throw notFound("Document");
  if (doc.iaManaged) {
    throw badRequest("This document is written from the project's IA: its requirements are its items. Change it on the IA page (Requirements › IA).");
  }
  if (doc.kind === "PRD") {
    throw badRequest(
      "A PRD is product background: the AI reads it whenever it drafts test cases, so it is not read into requirements. To read requirements out of it, upload it as an FRD.",
    );
  }

  await assertNotIaSource(doc.projectId, doc.id);

  const busy = await prisma.aiJob.findFirst({
    where: { docId, kind: "EXTRACT_REQUIREMENTS", status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (busy) throw badRequest("This document is already being read.");

  return enqueueJob({
    projectId: doc.projectId,
    kind: "EXTRACT_REQUIREMENTS",
    userId: user.id,
    docId: doc.id,
  });
}

// Started over after a restart, it is a re-read of the same version, which
// keeps what the interrupted reading found (see startRequirementReading).
defineJob("EXTRACT_REQUIREMENTS", async (job) => {
  const docId = job.docId;
  if (!docId) throw notFound("Document");
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { id: true, projectId: true, title: true, kind: true, content: true },
  });
  if (!doc) throw notFound("Document");
  return async ({ token, progress, throwIfCancelled, signal }) => {
    const parts = splitDocument(doc.content, EXTRACT_PART_CHARS);
    const devRequest = readDevRequest(doc.content) !== null;
    await progress(0, parts.length);

    const reading = await startRequirementReading(docId);
    // Codes from earlier parts of *this* run. The document's existing codes
    // are listed apart: re-extraction is meant to land on them again.
    const taken: string[] = [];
    let position = 0;
    let found = 0;

    for (const [index, text] of parts.entries()) {
      const reply = await askClaude({
        token,
        signal,
        system: EXTRACT_SYSTEM,
        prompt: extractPrompt({
          title: doc.title,
          kind: doc.kind,
          part: index + 1,
          parts: parts.length,
          takenCodes: taken,
          previous: reading.previous,
          devRequest,
          text,
        }),
      });

      const seen = new Set(taken);
      const items: ExtractedRequirement[] = parseItems(
        reply,
        "requirements",
        extractedRequirementSchema,
      )
        // An API spec's operations are coded by their Identifier, exactly.
        .map((item) => ({ ...item, code: apiSpecIdentifier(doc.content, item.code) ?? item.code }))
        .filter((item) => {
          // The model was told not to repeat codes; hold it to that.
          if (seen.has(item.code)) return false;
          seen.add(item.code);
          return true;
        });

      // Cancelled: earlier parts stay saved; this one is not.
      throwIfCancelled();
      reading.expect(items.map((item) => item.code));
      for (const item of items) await reading.save(item, position++);
      found += items.length;
      taken.push(...items.map((item) => item.code));
      await progress(index + 1, parts.length);
    }

    if (found === 0) {
      // Nothing to compare: marking every earlier requirement missing
      // would only bury them.
      throw new AiError(
        "The AI found no testable requirements in this document.",
      );
    }
    const tally = await reading.finish();
    telegramRequirementsToVerify(docId);
    if (!reading.previous.length) return `Found ${found} requirements`;
    return [
      `Version ${reading.version}: ${found} requirements`,
      tally.added ? `${tally.added} new` : null,
      tally.changed ? `${tally.changed} changed` : null,
      tally.missing ? `${tally.missing} not found — review them` : null,
      tally.toConfirm ? `${tally.toConfirm} may be renamed — confirm` : null,
      !tally.added && !tally.changed && !tally.missing ? "no changes" : null,
    ]
      .filter(Boolean)
      .join(", ");
  };
});

// ---------------------------------------------------------------------------
// Test case generation
// ---------------------------------------------------------------------------

const GENERATE_SYSTEM = `You are a senior QA engineer writing black-box manual test cases from requirements.
Every case must be executable by a tester who has only the running application and the requirements — no source code, no internal knowledge.
You never invent product behaviour. Where a requirement does not say what should happen, the expected result says what to check, and what the PO has to settle goes in openQuestions.
You answer with JSON only.`;

/**
 * The project's modules with the sub-modules their cases use, for Claude to
 * reuse: "Customers (sub-modules: Create, Delete), Login".
 */
export async function moduleOutline(projectId: string): Promise<string> {
  const [modules, groups] = await Promise.all([
    prisma.module.findMany({
      where: { projectId },
      orderBy: { position: "asc" },
      select: { id: true, name: true },
    }),
    prisma.testCase.groupBy({
      by: ["moduleId", "subModule"],
      where: { projectId, subModule: { not: null } },
      orderBy: { subModule: "asc" },
    }),
  ]);
  if (modules.length === 0) return "none yet";
  return modules
    .map((mod) => {
      const subs = groups.filter((g) => g.moduleId === mod.id).map((g) => g.subModule);
      return subs.length ? `${mod.name} (sub-modules: ${subs.join(", ")})` : mod.name;
    })
    .join(", ");
}

/**
 * The module a section heading names, as an IA sheet's Module row reads after
 * upload ("Module 1: Login & Security" → "Login & Security"). Other headings
 * ("3.2 Billing") name no module: the model picks one.
 */
export function moduleFromSection(section: string | null | undefined): string | undefined {
  const name = section?.match(/^module\s+[\w.]*\s*:\s*(.+)$/i)?.[1]?.trim();
  return name ? name.slice(0, 120) : undefined;
}

/** The prompt rule for sub-modules, shared with exploring. */
export const SUB_MODULE_RULE =
  "subModule: the part of the module the case belongs to — usually the action or screen, e.g. Create, Edit, Delete, Search, List. Reuse an existing sub-module when one fits; leave it empty when the module has no natural parts.";

const DEPTH_GUIDE: Record<GenerationDepth, string> = {
  essential:
    "1–3 cases per requirement: the main positive path and the most important negative or validation case.",
  thorough:
    "3–8 cases per requirement: positive paths, negative and validation cases, boundary values, roles and permissions, and state transitions where they apply.",
};

/**
 * What a test step looks like on each platform. The model writes very
 * different cases for "the login API" and "the login screen", and should.
 */
const PLATFORM_GUIDE: Record<Platform, string> = {
  WEB: "Web application in a desktop browser. Steps are user actions on pages: navigate, click, type, select.",
  API: "HTTP API, tested without a UI. Each step is a request: method, endpoint, notable headers and the body with concrete values. The expected result names the status code and the response fields to check. When the requirements do not name the endpoint, describe the operation and ask for the endpoint in openQuestions.",
  IOS: "Native iOS app on an iPhone. Steps are app actions: tap, swipe, type, grant or deny permissions, background and resume the app, where relevant.",
  ANDROID: "Native Android app on a phone. Steps are app actions: tap, swipe, type, grant or deny permissions, use the system back button, background and resume the app, where relevant.",
};

/** Requirements per call — fewer when each one yields more cases. */
const BATCH_SIZE: Record<GenerationDepth, number> = { essential: 6, thorough: 3 };

type RequirementForPrompt = {
  id: string;
  code: string;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  openQuestions: string | null;
  testCases: { testCase: { title: string } }[];
  /** Titles of drafts still waiting in Review drafts for this requirement. */
  pendingDrafts?: string[];
};

function generatePrompt(options: {
  projectName: string;
  platform: Platform;
  depth: GenerationDepth;
  /** From `moduleOutline`. */
  modules: string;
  instructions?: string;
  /** The project's PRDs, from `productBackground`. */
  background?: string;
  /** The documents these requirements were read from, from `sourceBackground`. */
  source?: string;
  requirements: RequirementForPrompt[];
}) {
  const requirements = options.requirements
    .map((req) =>
      [
        `[${req.code}] ${req.title}`,
        req.description && `Description: ${req.description}`,
        req.acceptanceCriteria && `Acceptance criteria:\n${req.acceptanceCriteria}`,
        req.openQuestions && `Open questions:\n${req.openQuestions}`,
        (req.testCases.length > 0 || (req.pendingDrafts?.length ?? 0) > 0) &&
          `Already covered by (do not duplicate):\n${[
            ...req.testCases.map((link) => link.testCase.title),
            ...(req.pendingDrafts ?? []).map((title) => `${title} (draft waiting for review)`),
          ]
            .map((title) => `- ${title}`)
            .join("\n")}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");

  return `Project: ${options.projectName}
Platform under test: ${options.platform} — ${PLATFORM_GUIDE[options.platform]}
Existing modules (reuse a name when one fits): ${options.modules}
How many cases: ${DEPTH_GUIDE[options.depth]}
${options.instructions ? `Extra instructions from QA: ${options.instructions}\n` : ""}${
    options.background
      ? `
Product background, from the PRD — for context only: who the users are, their goals, business rules and terms. Use it to make the cases realistic; write cases only for the requirements below, never for something only the PRD mentions.
"""
${options.background}
"""
`
      : ""
  }${
    options.source
      ? `
The document these requirements come from — for context only: the goals, users, flows and rules around them. Use it to make the cases realistic; write cases only for the requirements below, never for another part of the document.
"""
${options.source}
"""
`
      : ""
  }
Requirements:

${requirements}

Rules:
- Each case checks one thing, and its title says what, e.g. "Login rejects a wrong password with an error message".
- A flow over several screens is not one thing: each case is about one screen or action of it. Its steps go through the earlier screens to get there, but its expected result does not check them again. What one action leads to is one case: the screen it opens and what that screen shows go together, never two cases with the same steps.
- One case is one user in one session. Where another kind of user sees something different, that is another case.
- Keep to the number of cases above, the most important first. Within it, being short never drops a message or on-screen text the acceptance criteria give: the case for that screen checks it.
- requirementCodes: the codes above that the case verifies.
- module: the feature area, a short name.
- ${SUB_MODULE_RULE}
- preconditions: state and data needed before step 1 — accounts, roles, existing records. Never a screen in the middle of a flow ("is on the Verify popup"): getting there is steps. Describe an account by what it is ("a Main User with a phone and no email"), here and in the steps; never make up a username, password or ID for it.
- steps: an array of concrete steps for this platform, with the test data in them, e.g. "Enter \\"user@test.com\\" in Email". Someone who does not know the product can follow them: step 1 opens a page or screen that can be opened directly (the login page, or a menu page for a signed-in user), and no action on the way is left out. One short line each; filling in a form and submitting it can be one. Looking at the result is not a step: never "Read the text" or "Check the buttons".
- expectedResult: an array of what the tester sees after the last step, one short check each, usually 1 to 4: only what the title is about, not every detail of the screen. Give messages, limits, amounts and formats exactly as the requirements do; shorten the words around them, never the values.
- openQuestions: what the PO must confirm before this case can pass or fail for sure — a message, limit or rule the requirements leave open. One per line starting "- "; empty when there are none. Never write "(confirm with PO)" or similar in the other fields: the expected result states only what to check.
- testType: one of ${TEST_TYPES.join(", ")}.
- ${POLARITY_RULE}
- priority: one of ${PRIORITIES.join(", ")}, by business impact.
- Write in the same language as the requirements.

Answer with JSON only, in exactly this shape:
{"testCases":[{"requirementCodes":[""],"module":"","subModule":"","title":"","preconditions":"","steps":[""],"expectedResult":[""],"openQuestions":"","testType":"FUNCTIONAL","polarity":"POSITIVE","priority":"MEDIUM"}]}`;
}

/** Past this, a background is cut short; the requirements matter more. */
const BACKGROUND_CHARS = 30_000;

type DocText = { title: string; version: number; content: string };

/**
 * The text of these documents, newest first: documents by when they were
 * added, each one's versions latest first. A document gives its current
 * version, unless `versionsOf` names the versions to give (the ones the IA
 * was generated from) or `allVersions` asks for every one. A version the
 * same as a later one, and converted API specs, are left out.
 */
export async function documentTexts(
  docIds: string[],
  options: { versionsOf?: Map<string, Set<number>>; allVersions?: boolean } = {},
): Promise<DocText[]> {
  if (!docIds.length) return [];
  const docs = await prisma.requirementDoc.findMany({
    where: { id: { in: docIds } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      title: true,
      version: true,
      content: true,
      versions: { orderBy: { version: "desc" }, select: { version: true, content: true } },
    },
  });
  const texts: DocText[] = [];
  for (const doc of docs) {
    const wanted = options.versionsOf?.get(doc.id);
    const versions = [{ version: doc.version, content: doc.content }, ...doc.versions].filter((one) =>
      wanted ? wanted.has(one.version) : options.allVersions || one.version === doc.version,
    );
    const seen = new Set<string>();
    for (const one of versions) {
      const content = one.content.trim();
      if (!content || seen.has(content) || isConvertedApiSpec(content)) continue;
      seen.add(content);
      texts.push({ title: doc.title, version: one.version, content });
    }
  }
  return texts;
}

/**
 * Documents as one background, newest first, so what is cut when it runs
 * long is the oldest text — never a release's latest changes.
 */
export function newestFirst(texts: DocText[], limit: number, what: string): string | undefined {
  if (!texts.length) return undefined;
  const several = texts.length > 1;
  const body = texts
    .map((text) => `# ${text.title}${several ? ` (version ${text.version})` : ""}\n\n${text.content}`)
    .join("\n\n");
  const note = several
    ? "Newest first. Where two disagree, the newer one is right; an older one still describes what the newer ones leave unchanged.\n\n"
    : "";
  const text = `${note}${body}`;
  return text.length > limit ? `${text.slice(0, limit)}\n[… the rest, the oldest ${what}, is left out]` : text;
}

/**
 * The project's PRDs as background for drafting, newest first, each with its
 * earlier versions: a new version may give only a release's changes. A PRD
 * is not read into requirements (unless uploaded as an FRD).
 */
export async function productBackground(projectId: string): Promise<string | undefined> {
  const prds = await prisma.requirementDoc.findMany({ where: { projectId, kind: "PRD" }, select: { id: true } });
  return newestFirst(await documentTexts(prds.map((prd) => prd.id), { allVersions: true }), BACKGROUND_CHARS, "PRD text");
}

/**
 * The documents requirements were read from, as background for drafting
 * their cases: a requirement keeps only what to test, while its document also
 * has the goals, flows and rules around it. Not PRDs (`productBackground` has
 * them) and not API specs, whose requirements already carry their fields.
 *
 * The IA's requirements keep only what its rows say: the FRDs it was
 * generated from have the detail — fields, limits, messages. They come first,
 * every version the IA was generated from, newest first: a release's file of
 * only its changes leaves the earlier ones describing the rest.
 */
export async function sourceBackground(docIds: string[]): Promise<string | undefined> {
  const found = await prisma.requirementDoc.findMany({
    where: { id: { in: docIds }, kind: { not: "PRD" } },
    select: { id: true, projectId: true, iaManaged: true },
  });
  const ia = found.find((doc) => doc.iaManaged);
  const versionsOf = ia ? await iaSourceVersions(ia.projectId) : new Map<string, Set<number>>();
  const frds = versionsOf.size
    ? await prisma.requirementDoc.findMany({
        where: { id: { in: [...versionsOf.keys()] }, projectId: ia!.projectId, kind: { not: "PRD" }, iaManaged: false },
        select: { id: true },
      })
    : [];
  const frdIds = frds.map((doc) => doc.id);
  const texts = [
    ...(await documentTexts(frdIds, { versionsOf })),
    ...(await documentTexts(found.map((doc) => doc.id).filter((id) => !frdIds.includes(id)))),
  ];
  return newestFirst(texts, BACKGROUND_CHARS, "document text");
}

/**
 * The requirements to draft for, in batches with no code twice. A code is
 * unique in its document only — every development request has its own FR-01 —
 * and the AI answers by code, so two in one batch could link a case to the
 * wrong document's requirement.
 */
async function batchByCode(requirementIds: string[], size: number): Promise<string[][]> {
  const rows = await prisma.requirement.findMany({
    where: { id: { in: requirementIds } },
    select: { id: true, code: true },
  });
  const codeOf = new Map(rows.map((row) => [row.id, row.code]));
  const batches: string[][] = [];
  let codes = new Set<string>();
  for (const id of requirementIds) {
    // One deleted meanwhile keeps its place, and is skipped when its batch is read.
    const code = codeOf.get(id) ?? id;
    const batch = batches.at(-1);
    if (!batch || batch.length >= size || codes.has(code)) {
      batches.push([id]);
      codes = new Set([code]);
    } else {
      batch.push(id);
      codes.add(code);
    }
  }
  return batches;
}

export async function startGeneration(
  projectId: string,
  user: SessionUser,
  options: Required<Pick<GenerateTestCasesInput, "requirementIds">> & {
    platform?: Platform;
    depth: GenerationDepth;
    instructions?: string;
    /** The AI model to use; the server's default when absent. */
    model?: AiModel;
  },
): Promise<AiJobDto> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true },
  });
  if (!project) throw notFound("Project");
  const input = {
    ...options,
    platform: await resolveProjectPlatform(projectId, options.platform),
  };

  const requirementIds = (
    await prisma.requirement.findMany({
      where: { projectId, id: { in: input.requirementIds } },
      orderBy: [{ doc: { createdAt: "asc" } }, { position: "asc" }],
      select: { id: true },
    })
  ).map((row) => row.id);
  if (requirementIds.length === 0) {
    throw badRequest("None of the selected requirements exist any more.");
  }

  return enqueueJob({
    projectId,
    kind: "GENERATE_TEST_CASES",
    userId: user.id,
    input: { ...input, requirementIds },
  });
}

defineJob("GENERATE_TEST_CASES", async (job) => {
  const projectId = job.projectId;
  const input = job.input as {
    requirementIds: string[];
    platform: Platform;
    depth: GenerationDepth;
    instructions?: string;
    model?: AiModel;
  };
  const { requirementIds } = input;
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true },
  });
  if (!project) throw notFound("Project");

  return async ({ jobId, token, progress, throwIfCancelled, signal }) => {
    const batchSize = BATCH_SIZE[input.depth];
    // Read once: the PRD does not change while the job runs.
    const background = await productBackground(projectId);
    const batches = await batchByCode(requirementIds, batchSize);
    // Started over after a restart, it carries on after the last batch it
    // saved rather than drafting those requirements twice.
    const done = Math.min(job.progressDone, batches.length);
    await progress(done, batches.length);

    let drafted = done > 0 ? await prisma.testCaseDraft.count({ where: { jobId } }) : 0;
    for (const [index, ids] of batches.entries()) {
      if (index < done) continue;
      // Read per batch, so modules and coverage added by earlier batches —
      // or by QA meanwhile — are taken into account.
      const [requirements, modules, ia] = await Promise.all([
        prisma.requirement.findMany({
          where: { id: { in: ids } },
          orderBy: { position: "asc" },
          select: {
            id: true,
            docId: true,
            code: true,
            title: true,
            description: true,
            acceptanceCriteria: true,
            openQuestions: true,
            section: true,
            doc: { select: { iaManaged: true } },
            testCases: {
              where: { testCase: { deletedAt: null } },
              select: { testCase: { select: { title: true } } },
            },
          },
        }),
        moduleOutline(projectId),
        currentIaItems(projectId),
      ]);
      if (requirements.length === 0) continue;
      // Drafts not reviewed yet count as covered too, so drafting again
      // before Review drafts is worked through does not write them twice.
      const pending = await prisma.testCaseDraft.findMany({
        where: { projectId, status: "PENDING", requirementIds: { hasSome: ids } },
        select: { title: true, requirementIds: true },
        orderBy: { createdAt: "asc" },
      });
      const withPending = requirements.map((req) => ({
        ...req,
        pendingDrafts: pending.filter((d) => d.requirementIds.includes(req.id)).map((d) => d.title),
      }));
      const source = await sourceBackground([...new Set(requirements.map((req) => req.docId))]);

      const reply = await askClaude({
        token,
        signal,
        model: input.model,
        system: GENERATE_SYSTEM,
        prompt: generatePrompt({
          projectName: project.name,
          platform: input.platform,
          depth: input.depth,
          modules,
          instructions: input.instructions,
          background,
          source,
          requirements: withPending,
        }),
      });

      const idByCode = new Map(requirements.map((req) => [req.code, req.id]));
      const moduleById = new Map(requirements.map((req) => [req.id, moduleFromSection(req.section)]));
      // An IA requirement's case goes under its IA module and feature, so the
      // test case list follows the IA however the model named things.
      const placeById = new Map(
        requirements.map((req) => [req.id, req.doc.iaManaged ? iaPlacement(ia, req.code) : null]),
      );
      const cases = parseItems(reply, "testCases", draftReplySchema).map(cleanGenerated);

      // Cancelled: earlier batches' drafts stay for review; this one is not saved.
      throwIfCancelled();
      await prisma.testCaseDraft.createMany({
        data: cases.map((testCase) => {
          const linked = testCase.requirementCodes
            .map((code) => idByCode.get(code.trim()))
            .filter((id): id is string => Boolean(id));
          // The document names the module: the case goes there, not under a
          // similar existing one the model picked.
          const named = linked.map((id) => moduleById.get(id)).find(Boolean)
            ?? (requirements.length === 1 ? moduleById.get(requirements[0]!.id) : undefined);
          // The first requirement places it, as it names its TC ID on accept.
          const firstId = linked[0] ?? (requirements.length === 1 ? requirements[0]!.id : undefined);
          const placed = firstId ? placeById.get(firstId) : null;
          return {
            projectId,
            jobId,
            origin: "REQUIREMENTS" as const,
            moduleName: placed?.module ?? named ?? testCase.module,
            subModule: placed ? placed.subModule : testCase.subModule,
            title: testCase.title,
            preconditions: testCase.preconditions ?? null,
            steps: testCase.steps ?? null,
            expectedResult: testCase.expectedResult ?? null,
            openQuestions: testCase.openQuestions ?? null,
            testType: testCase.testType,
            polarity: testCase.polarity,
            priority: testCase.priority,
            platform: input.platform,
            // A case the model did not tie to a code still came from this
            // batch; with one requirement in it, the link is unambiguous.
            requirementIds:
              linked.length > 0
                ? Array.from(new Set(linked))
                : requirements.length === 1
                  ? [requirements[0]!.id]
                  : [],
          };
        }),
      });
      drafted += cases.length;
      await progress(index + 1, batches.length);
    }

    if (drafted === 0) {
      throw new AiError("The AI did not write any test cases. Try again.");
    }
    return `Drafted ${drafted} test case${drafted === 1 ? "" : "s"} for ${requirementIds.length} requirement${requirementIds.length === 1 ? "" : "s"} — review them before they are added`;
  };
});
