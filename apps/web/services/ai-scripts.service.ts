import { randomUUID } from "node:crypto";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { badRequest, HttpError, notFound } from "@/lib/api";
import {
  AiError,
  askClaude,
  parseCodeReply,
  parseJsonBlock,
  type ClaudeImage,
} from "@/lib/claude";
import { PLATFORM_LABELS } from "@/lib/constants";
import { isAutomationConfigured } from "@/lib/runner-auth";
import type { SessionUser } from "@/lib/session";
import { errorHeadline } from "@/utils/error-line";
import { apiSpecPreamble, apiSpecSection } from "@/utils/openapi-markdown";
import {
  AUTOMATABLE_PLATFORMS,
  RUN_SPEEDS,
  baseUrlKind,
  environmentBaseUrl,
  type WebSite,
  TRIAGE_CATEGORIES,
  isAutomatablePlatform,
  type AiJobDto,
  type AiModel,
  type FailedRequest,
  type Platform,
  type RunTriageDto,
  type ScriptBatchResult,
  type ScriptReference,
  type ScriptJobRow,
  type RunItemStatus,
  type ScriptWritingResult,
} from "@wetestcase/dto";

import { defineJob, enqueueJob, getJob, stopQueuedJobs, sweepInterrupted } from "./ai-job.service";
import { saveAutomationScript } from "./automation-script.service";
import { getEnvironmentOutline } from "./run-environment.service";
import { scriptHelpersCode } from "./script-helpers.service";
import { queueRun, readItemEvidence, recordScriptCheckPass, waitForRun } from "./test-run.service";

/**
 * Claude and automation: writing a test case's script, and explaining why an
 * automated result failed.
 *
 * Writing is a loop against the real environment, not a guess from the
 * steps. For a Web case the runner first opens the start page and returns
 * its outline (Playwright's aria snapshot — every field and button by role
 * and name). Claude drafts from the case and that outline; the runner tries
 * the draft as a script check (which records nothing); on failure Claude sees
 * the error, the screenshot and the outline of the page where it stopped, and
 * repairs it. It stops on a pass, when it judges the product itself is wrong,
 * or when it needs something only QA knows. QA reviews the result before
 * anything is saved.
 *
 * Both run as background jobs on the subscription of whoever asked.
 */

const MAX_ATTEMPTS = 3;
/** How a variable's group reads to Claude: "for the Admin site". */
const GROUP_LABELS = { WEB: "Web site", ADMIN: "Admin site", API: "API" } as const;
const SNAPSHOT_CHARS = 30_000;

// ---------------------------------------------------------------------------
// Shared prompt pieces
// ---------------------------------------------------------------------------

type CaseForPrompt = {
  tcId: string;
  title: string;
  preconditions: string | null;
  steps: string | null;
  expectedResult: string | null;
  platform: Platform;
  site: WebSite;
  module: { name: string };
};

type EnvironmentOutline = Awaited<ReturnType<typeof getEnvironmentOutline>>;

function fixturesFor(testCase: { platform: Platform; site: WebSite }) {
  return testCase.platform === "API"
    ? "`request` (HTTP client on the API base URL — no browser is started)"
    : `\`page\`, \`context\`, \`browser\` (Chromium on the ${baseUrlKind(testCase)} base URL) and \`request\` (HTTP client on the API base URL, for setting up data)`;
}

function describeCase(testCase: CaseForPrompt) {
  return [
    `Test case ${testCase.tcId}: ${testCase.title}`,
    `Module: ${testCase.module.name} · Platform: ${PLATFORM_LABELS[testCase.platform]}${
      testCase.platform === "WEB" && testCase.site === "ADMIN"
        ? " · Site: Admin (page.goto paths open on the Admin base URL)"
        : ""
    }`,
    testCase.preconditions && `Preconditions:\n${testCase.preconditions}`,
    `Steps:\n${testCase.steps || "(none written — work from the title and expected result)"}`,
    `Expected result:\n${testCase.expectedResult || "(none written — infer the obvious check from the title)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function describeEnvironment(env: EnvironmentOutline) {
  const vars = env.variables.length
    ? env.variables
        .map(
          (v) =>
            `- vars.${v.key}${v.secret ? " (secret)" : ""}${v.group ? ` — for the ${GROUP_LABELS[v.group]}` : ""}${
              v.empty
                ? ' — HAS NO VALUE in this environment; it reads as "". If the test fails on it, say QA must fill it in on the Environments page'
                : ""
            }`,
        )
        .join("\n")
    : "(none — if the test needs an account, use a vars.NAME you suggest and say so in notes)";
  return `Environment "${env.name}"
Web base URL: ${env.webBaseUrl ?? "(none)"}
Admin base URL: ${env.adminBaseUrl ?? "(none)"}${env.adminBaseUrl ? ` (start page ${env.adminStartPath})` : ""}
API base URL: ${env.apiBaseUrl ?? "(none)"}
Variables available (values are hidden from you):
${vars}`;
}

export function describeFailedRequests(requests: FailedRequest[] | undefined) {
  if (!requests?.length) return "";
  return `
Requests that went wrong during the test (the application's own answers — often the real reason):
${requests
  .slice(0, 20)
  .map((r) => `- ${r.method} ${r.url} → ${r.status ?? "no response"} ${r.statusText}`.trimEnd())
  .join("\n")}
`;
}

export function describePage(snapshot: string | null, where: string) {
  if (!snapshot) return `No page outline is available ${where}.`;
  const trimmed =
    snapshot.length > SNAPSHOT_CHARS
      ? `${snapshot.slice(0, SNAPSHOT_CHARS)}\n… (cut)`
      : snapshot;
  return `Page outline ${where} (Playwright aria snapshot; use these roles and names):
\`\`\`yaml
${trimmed}
\`\`\``;
}

// ---------------------------------------------------------------------------
// Writing a script
// ---------------------------------------------------------------------------

const WRITE_SYSTEM = `You are a senior QA automation engineer. You turn a manual black-box test case into a Playwright test script in TypeScript, and you repair it when it fails against the real application.

You write only the body of an async test function. The runner wraps it: never write imports, test(...), describe(...) or a function around it. To use a Node module, load it with await: const crypto = await import("node:crypto");

Rules:
- Paths are relative to the environment's base URL: page.goto("/login"), request.get("/users"). Never hard-code a host.
- Never hard-code accounts, passwords, OTPs or tokens. Use vars.NAME from the variables listed. If the test needs a value that is not listed, use a sensible vars.NAME anyway and say in notes that QA must add it.
- A value that changes every time and only a person receives — an OTP or verification code sent by SMS or email — cannot be a variable. Get it with const code = await ask("Enter the 6-digit code sent by SMS") at the moment the code has been sent, then type it in. The run pauses and QA types it on the run page. Use ask only for such values, never for accounts or passwords. Say in notes that the test asks for it.
- A test can be one step of a scenario — e.g. "create a QR" (API), then "pay it" (Web), then "check the transaction" (Admin) — run in order. When this test produces something a later step will need (a new record's id, a QR code, an access token), keep it with save("qrId", body.data.qrId) right after it is read, and say in notes what it saves; save a token or other secret with save("accessToken", token, { secret: true }). A test that needs such a value from an earlier step reads it as vars.qrId — say in notes which earlier step must save it.
- vars are for accounts, secrets and settings — not for the records a test works on. When the test edits, deletes, finds or otherwise needs a record (a customer, an order), the script creates it first, through the same screens a user would, with a unique name such as \`QA Delete ${"${Date.now()}"}\`, and keeps that name in a const for the later steps. Never depend on records that happen to exist, and never ask QA for a variable naming one.
- Find elements the way a user does: getByRole, getByLabel, getByPlaceholder, getByText — using names that appear in the page outline. Use a CSS selector only when nothing else identifies the element.
- Follow the test case's steps in order, with a short comment for each step.
- End with expect(...) assertions that prove the expected result. A script with no assertion proves nothing.
- In a Web test, right after the assertions that show an expected result, call await capture("…") with a short label of what the screen shows — e.g. await capture("Customer found in search"). It saves a screenshot of that moment for QA; the runner also takes one when the test ends, so capture only when later steps change the screen. At most three per script. Never in an API test.
- Do not use page.waitForTimeout: locators and expect already wait.
- A confirmation can be a native browser popup (window.confirm/alert) instead of a dialog on the page. It never appears in the page outline or screenshot, and unless handled it is cancelled. The console output says when one appeared. Handle it with page.once("dialog", async (d) => { expect(d.message()).toContain("…"); await d.accept(); }) registered before the click that opens it.
- Never weaken or remove an assertion to make a test pass. If the application does not do what the test case expects, that is a finding about the product, not a script problem.

Answer with the complete script in one \`\`\`ts block, then a \`\`\`json block: {"verdict": "...", "change": "...", "notes": "..."}. "change" is one short sentence, under 15 words, on what this version does differently from the one before — for a first version, how it goes about the test — e.g. "Picks Non-Taxable inside the dialog instead of the table cell". Notes are for QA: one to three sentences. Both always in English — whatever language the application or its pages are in.`;

function firstDraftPrompt(options: {
  testCase: CaseForPrompt;
  env: EnvironmentOutline;
  startPath: string;
  instructions?: string;
  snapshot: string | null;
}) {
  const isApi = options.testCase.platform === "API";
  return `${describeCase(options.testCase)}

${describeEnvironment(options.env)}

In scope: ${fixturesFor(options.testCase)}, plus expect, vars, env (env.name, env.webUrl, env.adminUrl, env.apiUrl), ask(question)${isApi ? "" : " and capture(label)"}.
${options.instructions ? `\nInstructions from QA: ${options.instructions}\n` : ""}
${
  isApi
    ? "No endpoint list is available beyond what the steps say. When an endpoint is not stated, use the most likely REST path and say so in notes."
    : `The browser opened ${options.startPath}. ${options.snapshot ? "A screenshot of it is attached." : ""}\n\n${describePage(options.snapshot, `of ${options.startPath}`)}`
}

Write the first version of the script. Use "draft" as the verdict.`;
}

function repairPrompt(options: {
  testCase: CaseForPrompt;
  env: EnvironmentOutline;
  instructions?: string;
  attempt: number;
  code: string;
  status: string;
  error: string | null;
  log: string | null;
  snapshot: string | null;
  hasScreenshot: boolean;
  failedRequests?: FailedRequest[];
  /** How the scenario steps before this case went in that try. */
  earlierSteps?: string;
  /** QA's hint after seeing earlier tries. */
  hint?: string;
}) {
  const passed = options.status === "PASSED";
  return `${describeCase(options.testCase)}

${describeEnvironment(options.env)}

In scope: ${fixturesFor(options.testCase)}, plus expect, vars, env, ask(question)${options.testCase.platform === "API" ? "" : " and capture(label)"}.
${options.instructions ? `\nInstructions from QA: ${options.instructions}\n` : ""}${
    options.hint
      ? `
Hint from QA after watching your earlier tries — it is first-hand knowledge of the application, so trust it over anything you assumed:
${options.hint}
`
      : ""
  }
${
  passed
    ? `The script below ran against ${options.env.name} and passed. QA wants it changed as the hint says.`
    : `Attempt ${options.attempt} of the script ran against ${options.env.name} and did not pass.`
}

\`\`\`ts
${options.code}
\`\`\`

Result: ${options.status}
Error:
${options.error ?? "(none reported)"}
${options.log ? `\nConsole output:\n${options.log.slice(-3000)}\n` : ""}
${options.hasScreenshot ? "A screenshot of where it stopped is attached.\n" : ""}${options.earlierSteps ?? ""}${describeFailedRequests(options.failedRequests)}
${describePage(options.snapshot, "where it stopped")}

Decide which one applies and answer with the full script and that verdict:
- "script_fixed": the script was wrong — a locator, a step, the order, a path. Return the corrected script.
- "product_bug": the script did reach the check, and the application does not do what the expected result says. Return the script with its assertion intact and explain the difference in notes.
- "needs_info": it cannot go further without something only QA can provide — an account, an OTP, a CAPTCHA bypass, an endpoint. Return the script as far as it can go and say exactly what is needed.`;
}

const verdictSchema = z
  .object({
    verdict: z.enum(["draft", "script_fixed", "product_bug", "needs_info"]).catch("draft"),
    notes: z.string().catch(""),
    change: z.string().trim().max(200).catch(""),
  })
  .catch({ verdict: "draft", notes: "", change: "" });

/** Most spec sections one prompt carries — a case rarely spans more. */
const MAX_SPEC_SECTIONS = 5;

/**
 * The API spec's own definition of the operations an API case verifies:
 * its requirements' sections in an uploaded Swagger / OpenAPI document or
 * Postman collection. Field names, required fields and status codes come from
 * here rather than from the case's prose.
 *
 * Each spec's overview comes first (apiSpecPreamble): its base path and auth,
 * and a collection's pre-request scripts — without those a script sends a
 * plain body where the API takes only an encrypted one.
 */
export async function findApiSpecSections(testCase: { id: string; platform: Platform }): Promise<string[]> {
  if (testCase.platform !== "API") return [];
  const links = await prisma.testCaseRequirement.findMany({
    where: { testCaseId: testCase.id },
    select: { requirement: { select: { code: true, doc: { select: { content: true } } } } },
  });
  const byDoc = new Map<string, Set<string>>();
  for (const { requirement } of links) {
    const section = requirement.doc ? apiSpecSection(requirement.doc.content, requirement.code) : null;
    if (!section) continue;
    byDoc.set(requirement.doc!.content, (byDoc.get(requirement.doc!.content) ?? new Set()).add(section));
  }
  const out: string[] = [];
  let sections = 0;
  for (const [content, docSections] of byDoc) {
    const taken = [...docSections].slice(0, MAX_SPEC_SECTIONS - sections);
    if (!taken.length) break;
    sections += taken.length;
    const preamble = apiSpecPreamble(content);
    out.push(...(preamble ? [preamble] : []), ...taken);
  }
  return out;
}

/**
 * The project's shared helpers (script-helpers.service.ts), already in scope
 * in every script: the AI calls them instead of writing its own copy.
 */
export function withHelpers(code: string): string {
  if (!code) return "";
  return `The project's shared helpers — the runner puts this code before every script, in the same test body, so its functions and constants are already in scope. Call them; never copy or redefine them, and never write your own version of what one does (encrypting a body, getting a token). A failure inside one is in the helpers, not in this script:
<shared-helpers>
${code}
</shared-helpers>

`;
}

function withApiSpec(sections: string[]): string {
  if (!sections.length) return "";
  return `The API spec's overview and its definition of the operations this case tests — use its paths, field names, required fields and status codes exactly, and do whatever its pre-request scripts do to a request (encrypt or sign the body, add headers) in the script itself; the test case's steps decide what to test:
<api-spec>
${sections.join("\n\n")}
</api-spec>

`;
}

/** How many other cases' scripts go into a prompt, and how much of each. */
const MAX_REFERENCES = 3;
const REFERENCE_CHARS = 8_000;

type ReferenceScript = ScriptReference & { code: string };

const asReference = ({ testCaseId, tcId, title }: ReferenceScript): ScriptReference => ({ testCaseId, tcId, title });

/**
 * Scripts from other cases in the project that have passed — the same module
 * first, then the most recently changed. They already know how to log in, find
 * the menus and fill the forms, which Claude would otherwise rediscover try by
 * try.
 */
async function findReferenceScripts(testCase: {
  id: string;
  projectId: string;
  moduleId: string;
  platform: Platform;
}): Promise<ReferenceScript[]> {
  const scripts = await prisma.automationScript.findMany({
    where: {
      verifiedAt: { not: null },
      testCaseId: { not: testCase.id },
      testCase: { projectId: testCase.projectId, platform: testCase.platform, deletedAt: null },
    },
    orderBy: { updatedAt: "desc" },
    take: 20,
    select: {
      code: true,
      testCase: { select: { id: true, tcId: true, title: true, moduleId: true } },
    },
  });
  const sameModule = (s: (typeof scripts)[number]) => (s.testCase.moduleId === testCase.moduleId ? 0 : 1);
  // A stable sort keeps the newest first within each group.
  return scripts
    .sort((a, b) => sameModule(a) - sameModule(b))
    .slice(0, MAX_REFERENCES)
    .map((s) => ({ testCaseId: s.testCase.id, tcId: s.testCase.tcId, title: s.testCase.title, code: s.code }));
}

function withReferences(references: ReferenceScript[]): string {
  if (!references.length) return "";
  const blocks = references.map((r) => {
    const code = r.code.length > REFERENCE_CHARS ? `${r.code.slice(0, REFERENCE_CHARS)}\n// … (cut)` : r.code;
    return `${r.tcId}: ${r.title}
\`\`\`ts
${code}
\`\`\``;
  });
  return `Scripts from other test cases in this project that pass against this application. Reuse their login, navigation, locators and ways of creating records wherever this case does the same thing — they are proven, so prefer them over guessing from the page outline. This case's own steps still decide what to test.

${blocks.join("\n\n")}

`;
}

/**
 * Whether a failed run got as far as a check and the check said no — the only
 * failure that says something about the product. A timeout or a crash stopped
 * the script before it could tell.
 */
function failedAtAssertion(item: { status: RunItemStatus; error: string | null }) {
  return item.status === "FAILED" && /^Error: expect\(/.test(errorHeadline(item.error));
}

/** One try for the panel: the script, how its run went, and what Claude changed. */
function attemptOf(
  draft: { code: string; change: string },
  runId: string,
  item: { status: RunItemStatus; error: string | null; durationMs: number | null },
): ScriptWritingResult["attempts"][number] {
  return {
    code: draft.code,
    runId,
    status: item.status,
    error: item.error,
    durationMs: item.durationMs,
    change: draft.change || undefined,
  };
}

function readDraft(reply: string) {
  const code = parseCodeReply(reply);
  if (!code) throw new AiError("The AI did not return a script.");
  return { code, ...verdictSchema.parse(parseJsonBlock(reply)) };
}

/** How much of each earlier step's script goes into a prompt. */
const STEP_CHARS = 4_000;

type ScenarioSteps = {
  id: string;
  name: string;
  /** 1-based place of this case in the scenario. */
  step: number;
  total: number;
  /** The steps before this case, in order; `code` is null for one with no script. */
  before: { testCaseId: string; tcId: string; title: string; platform: Platform; code: string | null }[];
};

/**
 * The steps before this case in a scenario, with their saved scripts. They
 * run ahead of every try, as they will when the scenario runs, so the
 * values they save() are real when this case reads them.
 */
async function loadScenarioSteps(scenarioId: string, testCase: { id: string; projectId: string }): Promise<ScenarioSteps> {
  const scenario = await prisma.scenario.findUnique({
    where: { id: scenarioId },
    select: {
      id: true,
      name: true,
      projectId: true,
      cases: {
        where: { testCase: { deletedAt: null } },
        orderBy: { position: "asc" },
        select: {
          testCase: {
            select: { id: true, tcId: true, title: true, platform: true, script: { select: { code: true } } },
          },
        },
      },
    },
  });
  if (!scenario || scenario.projectId !== testCase.projectId) throw notFound("Scenario");
  const index = scenario.cases.findIndex((c) => c.testCase.id === testCase.id);
  if (index < 0) throw badRequest(`This case is not in ${scenario.name}.`);
  return {
    id: scenario.id,
    name: scenario.name,
    step: index + 1,
    total: scenario.cases.length,
    before: scenario.cases.slice(0, index).map(({ testCase: c }) => ({
      testCaseId: c.id,
      tcId: c.tcId,
      title: c.title,
      platform: c.platform,
      code: c.script?.code ?? null,
    })),
  };
}

/** The names a script save()s, and whether each is kept secret. */
export function savedValueNames(code: string): { name: string; secret: boolean }[] {
  const found = new Map<string, boolean>();
  for (const match of code.matchAll(/\bsave\(\s*(["'`])([A-Za-z_]\w*)\1([^\n]*)/g)) {
    const secret = /secret\s*:\s*true/.test(match[3] ?? "");
    found.set(match[2]!, (found.get(match[2]!) ?? false) || secret);
  }
  return [...found].map(([name, secret]) => ({ name, secret }));
}

function withScenario(scenario: ScenarioSteps | null): string {
  if (!scenario || scenario.before.length === 0) return "";
  const saved = scenario.before.flatMap((step) =>
    step.code ? savedValueNames(step.code).map((v) => `- vars.${v.name}${v.secret ? " (secret)" : ""} — saved by ${step.tcId}`) : [],
  );
  const steps = scenario.before.map((step, index) => {
    if (!step.code) {
      return `Step ${index + 1} — ${step.tcId}: ${step.title} (${step.platform}) — HAS NO SCRIPT YET, so it does not run; anything it would save is missing.`;
    }
    const code = step.code.length > STEP_CHARS ? `${step.code.slice(0, STEP_CHARS)}\n// … (cut)` : step.code;
    return `Step ${index + 1} — ${step.tcId}: ${step.title} (${step.platform})
\`\`\`ts
${code}
\`\`\``;
  });
  return `This case is step ${scenario.step} of ${scenario.total} in the scenario "${scenario.name}". Every try of your script runs in one run with the steps before it, in order, first — as the scenario does. Values those steps save() are in vars when your script starts:
${saved.length ? saved.join("\n") : "(they save nothing)"}

Read what this case needs from them (a token, an id, a QR) through those exact vars names — never fetch or create it again here, and never rename it. If this case produces something a later step will need, save() it too.

The steps before this one:

${steps.join("\n\n")}

`;
}

/** How the steps before this case went in a try, for the repair prompt. */
function describeEarlierSteps(steps: { tcId: string; status: string; error: string | null }[]): string {
  if (steps.length === 0) return "";
  const lines = steps.map(
    (step) => `- ${step.tcId}: ${step.status}${step.status === "PASSED" ? "" : ` — ${errorHeadline(step.error) || "no error reported"}`}`,
  );
  const broken = steps.some((step) => step.status !== "PASSED");
  return `
The scenario steps before this case, in this try:
${lines.join("\n")}
${
  broken
    ? "A step before this one did not pass, so a value it saves may be missing — that is not this script's fault. Do not work around it by creating the data here; if this script failed because of it, answer needs_info and say which step QA must fix first.\n"
    : ""
}`;
}

type ScriptWritingInput = {
  environmentId: string;
  /** Blank means the environment's start page. */
  startPath?: string;
  instructions?: string;
  /** The AI model to use; the server's default when absent. */
  model?: AiModel;
  liveView?: boolean;
  speed?: keyof typeof RUN_SPEEDS;
  /** Save the script on the case if, and only if, it passed. */
  autoSave?: boolean;
  /** Groups the jobs of one "write scripts for these cases". */
  batchId?: string;
  /**
   * Pick up from an earlier script-writing job for this case — its last
   * script and where it stopped — with a hint from QA, instead of starting
   * over.
   */
  continueFrom?: { jobId: string; hint: string };
  /** A scenario whose earlier steps run before each try. */
  scenarioId?: string;
};

/**
 * What a script-writing job works from — the case, the environment, an
 * earlier job to continue — checked. Once when it is asked for, and again
 * when the job is built, in case any of it changed while it waited.
 */
async function loadScriptWriting(testCaseId: string, input: ScriptWritingInput) {
  const testCase = await prisma.testCase.findUnique({
    where: { id: testCaseId },
    select: {
      id: true,
      projectId: true,
      tcId: true,
      title: true,
      preconditions: true,
      steps: true,
      expectedResult: true,
      platform: true,
      site: true,
      moduleId: true,
      module: { select: { name: true } },
    },
  });
  if (!testCase) throw notFound("Test case");
  if (!isAutomatablePlatform(testCase.platform)) {
    throw badRequest(`${PLATFORM_LABELS[testCase.platform]} cases cannot be automated yet.`);
  }
  if (!isAutomationConfigured()) {
    throw new HttpError(503, "Automation is not set up on this server (RUNNER_TOKEN), so the AI cannot try its scripts.");
  }

  const env = await getEnvironmentOutline(input.environmentId, testCase.projectId);
  const kind = baseUrlKind(testCase);
  // Each site has its own start page.
  const startPath = input.startPath ?? (kind === "Admin" ? env.adminStartPath : env.startPath);
  if (!environmentBaseUrl(env, kind)) {
    throw badRequest(`${env.name} has no ${kind} base URL. Add it in Environments.`);
  }

  let earlier: ScriptWritingResult | null = null;
  if (input.continueFrom) {
    const job = await prisma.aiJob.findUnique({
      where: { id: input.continueFrom.jobId },
      select: { kind: true, status: true, result: true, input: true },
    });
    earlier = (job?.result as ScriptWritingResult | null) ?? null;
    if (
      !job ||
      job.kind !== "WRITE_SCRIPT" ||
      job.status !== "SUCCEEDED" ||
      earlier?.testCaseId !== testCaseId ||
      !earlier.code
    ) {
      throw badRequest("There is no finished script from the AI on this case to continue from.");
    }
  }
  const scenario = input.scenarioId ? await loadScenarioSteps(input.scenarioId, testCase) : null;
  return { testCase, env, startPath, earlier, scenario };
}

export async function startScriptWriting(
  testCaseId: string,
  user: SessionUser,
  input: ScriptWritingInput,
): Promise<AiJobDto> {
  const { testCase, startPath } = await loadScriptWriting(testCaseId, input);

  const busy = await prisma.aiJob.findFirst({
    where: {
      kind: "WRITE_SCRIPT",
      status: { in: ["QUEUED", "RUNNING"] },
      input: { path: ["testCaseId"], equals: testCaseId },
    },
    select: { id: true },
  });
  if (busy) throw badRequest("The AI is already writing a script for this case.");

  return enqueueJob({
    projectId: testCase.projectId,
    kind: "WRITE_SCRIPT",
    userId: user.id,
    input: { testCaseId, ...input, startPath },
  });
}

defineJob("WRITE_SCRIPT", async (job) => {
  const { testCaseId, ...input } = job.input as ScriptWritingInput & { testCaseId: string };
  const { testCase, env, startPath, earlier, scenario } = await loadScriptWriting(testCaseId, input);
  const userId = job.createdById;
  // The scenario's earlier steps that can run: those with a script.
  const stepsBefore = (scenario?.before ?? []).filter((step) => step.code !== null);
  return async ({ token, progress, setResult, throwIfCancelled, signal }) => {
    const isWeb = testCase.platform === "WEB";
    // One step before the tries: the start-page look, or picking up the
    // earlier script.
    const total = MAX_ATTEMPTS + (isWeb || earlier ? 1 : 0);
    let step = 0;
    await progress(step, total);

    // Earlier steps are shown in full already; no need to show them twice.
    const references = (await findReferenceScripts(testCase)).filter(
      (r) => !scenario?.before.some((step) => step.testCaseId === r.testCaseId),
    );
    const apiSpec = await findApiSpecSections(testCase);
    const helpers = await scriptHelpersCode(testCase.projectId);
    const result: ScriptWritingResult = {
      testCaseId,
      outcome: "failing",
      code: "",
      notes: "",
      references: references.map(asReference),
      scenario: scenario
        ? {
            id: scenario.id,
            name: scenario.name,
            step: scenario.step,
            total: scenario.total,
            before: scenario.before.map((step) => ({
              testCaseId: step.testCaseId,
              tcId: step.tcId,
              title: step.title,
              hasScript: step.code !== null,
            })),
          }
        : undefined,
      attempts: [],
    };

    /** How the scenario's earlier steps went in the latest try. */
    let earlierSteps: { tcId: string; status: string; error: string | null }[] = [];

    // In a scenario, the steps before this case run first, in order, in the
    // same run — so what they save() is there. Not for a look at the start page.
    const tryScript = async (code: string, { alone = false }: { alone?: boolean } = {}) => {
      throwIfCancelled();
      const before = alone ? [] : stepsBefore;
      const queued = await queueRun({
        projectId: testCase.projectId,
        userId,
        environment: env,
        purpose: "SCRIPT_CHECK",
        recordResults: false,
        liveView: input.liveView ?? false,
        slowMoMs: RUN_SPEEDS[input.speed ?? "normal"],
        inOrder: before.length > 0,
        items: [...before.map((step) => ({ testCaseId: step.testCaseId, code: step.code! })), { testCaseId, code }],
      });
      // Published before waiting, so the page can show this check live.
      result.currentRunId = queued.id;
      await setResult(result);
      // A step that asks QA something (a QR to scan) can wait up to 10 minutes.
      const waitMs =
        10 * 60_000 + before.reduce((sum, step) => sum + (/\bask\(/.test(step.code!) ? 11 : 3) * 60_000, 0);
      const run = await waitForRun(queued.id, waitMs);
      result.currentRunId = null;
      const item = run.items.at(-1);
      if (!item || item.testCase?.id !== testCaseId) throw new AiError("The script check came back empty.");
      earlierSteps = run.items.slice(0, -1).map((step) => ({
        tcId: step.testCase?.tcId ?? "?",
        status: step.status,
        error: step.error,
      }));
      return { runId: run.id, item, runError: run.error };
    };

    // 1. Look at the start page before writing anything — or, continuing,
    //    at where the earlier script stopped.
    let evidence: {
      snapshot: string | null;
      screenshot: ClaudeImage | null;
      failedRequests?: FailedRequest[];
    } = {
      snapshot: null,
      screenshot: null,
    };
    let previous: { code: string; status: string; error: string | null; log: string | null } | null = null;
    if (earlier) {
      const last = earlier.attempts.at(-1);
      const lastItem =
        last && last.code === earlier.code
          ? await prisma.testRunItem.findFirst({
              where: { runId: last.runId, testCaseId },
              select: { id: true, status: true, error: true, log: true, durationMs: true },
            })
          : null;
      if (lastItem && last) {
        previous = { code: earlier.code, status: lastItem.status, error: lastItem.error, log: lastItem.log };
        evidence = await readItemEvidence(lastItem.id);
        // Listed first, so the round shows what it picked up from.
        result.attempts.push({ code: earlier.code, runId: last.runId, status: lastItem.status, error: lastItem.error, durationMs: lastItem.durationMs, earlier: true });
      } else {
        // The earlier job ended on a script it never ran (it judged a
        // product bug or needed information): run it now to see.
        const check = await tryScript(earlier.code);
        previous = { code: earlier.code, status: check.item.status, error: check.item.error, log: check.item.log };
        evidence = await readItemEvidence(check.item.id);
        result.attempts.push({ code: earlier.code, runId: check.runId, status: check.item.status, error: check.item.error, durationMs: check.item.durationMs, earlier: true });
      }
      await setResult(result);
      await progress(++step, total);
    } else if (isWeb) {
      const probe = await tryScript(`await page.goto(${JSON.stringify(startPath)});`, { alone: true });
      if (probe.item.status !== "PASSED") {
        throw new AiError(
          `Could not open ${startPath} on ${env.name}: ${probe.item.error ?? probe.runError ?? "the page did not load"}`,
        );
      }
      evidence = await readItemEvidence(probe.item.id);
      await progress(++step, total);
    }

    // 2. Draft, try, repair.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      throwIfCancelled();
      const reply = await askClaude({
        token,
        signal,
        model: input.model,
        system: WRITE_SYSTEM,
        images: evidence.screenshot ? [evidence.screenshot] : undefined,
        prompt: withHelpers(helpers) + withApiSpec(apiSpec) + withReferences(references) + withScenario(scenario) + (previous
          ? repairPrompt({
              testCase,
              env,
              instructions: input.instructions,
              // Counting on from the earlier job's tries when continuing.
              attempt: (earlier?.attempts.length ?? 0) + attempt - 1,
              ...previous,
              snapshot: evidence.snapshot,
              hasScreenshot: Boolean(evidence.screenshot),
              failedRequests: evidence.failedRequests,
              earlierSteps: describeEarlierSteps(earlierSteps),
              // The hint is the reason for this job; it goes with every try.
              hint: input.continueFrom?.hint,
            })
          : firstDraftPrompt({
              testCase,
              env,
              startPath,
              instructions: input.instructions,
              snapshot: evidence.snapshot,
            })),
      });
      const draft = readDraft(reply);
      result.code = draft.code;
      result.notes = draft.notes;

      // Claude's judgement that the script is right and the product is
      // not (or that it needs QA) ends the loop: another run would only
      // repeat the same failure.
      //
      // A product-bug verdict on a script Claude has just changed is a
      // claim about code that never ran, though. Run it once first: a
      // failed assertion confirms it, with the failing line to show; a pass
      // means Claude was wrong and the script is good. Anything else — a
      // timeout, a crash — never reached a check, so it proves nothing
      // about the product: it is one more failed try to repair.
      if (draft.verdict === "product_bug" && draft.code !== previous?.code) {
        const { runId, item } = await tryScript(draft.code);
        result.attempts.push(attemptOf(draft, runId, item));
        await progress(++step, total);
        if (item.status === "PASSED") {
          result.outcome = "passed";
          result.notes = `The AI expected the product to fail this check, but the script passed when it ran. ${draft.notes}`.trim();
          await setResult(result);
          break;
        }
        if (!failedAtAssertion(item)) {
          result.notes = `The AI judged this a product bug, but its script never reached the check: ${errorHeadline(item.error)}. ${draft.notes}`.trim();
          await setResult(result);
          previous = { code: draft.code, status: item.status, error: item.error, log: item.log };
          evidence = await readItemEvidence(item.id);
          continue;
        }
      }
      if (draft.verdict === "product_bug" || draft.verdict === "needs_info") {
        result.outcome = draft.verdict;
        await setResult(result);
        break;
      }

      const { runId, item } = await tryScript(draft.code);
      result.attempts.push(attemptOf(draft, runId, item));
      await progress(++step, total);

      if (item.status === "PASSED") {
        result.outcome = "passed";
        await setResult(result);
        break;
      }
      await setResult(result);
      previous = { code: draft.code, status: item.status, error: item.error, log: item.log };
      evidence = await readItemEvidence(item.id);
    }

    if (input.autoSave && result.outcome === "passed") {
      // Verified against the environment; anything short of a pass waits
      // for QA on the case instead.
      await saveAutomationScript(testCaseId, userId, result.code, { verified: true });
      result.saved = true;
    }

    await progress(total, total);
    await setResult(result);
    return {
      passed: `Wrote a script that passes on ${env.name}`,
      product_bug: "Wrote a script — and it looks like the product does not meet the expected result",
      needs_info: "Wrote what it could — the AI needs something from QA to finish",
      failing: `Wrote a script, but it still fails after ${MAX_ATTEMPTS} attempts`,
    }[result.outcome];
  };
});

// ---------------------------------------------------------------------------
// Writing scripts for many cases
// ---------------------------------------------------------------------------

/**
 * Queue a script-writing job per case. They run one after another — they all
 * draw on the same person's subscription — and each is the same loop as for
 * a single case. Cases that cannot be written are skipped with the reason.
 */
export async function startScriptWritingBatch(
  projectId: string,
  user: SessionUser,
  input: {
    testCaseIds: string[];
    environmentId: string;
    startPath?: string;
    instructions?: string;
    skipScripted: boolean;
    autoSave: boolean;
  },
): Promise<ScriptBatchResult> {
  const env = await getEnvironmentOutline(input.environmentId, projectId);
  const cases = await prisma.testCase.findMany({
    where: { projectId, id: { in: input.testCaseIds } },
    orderBy: { tcId: "asc" },
    select: { id: true, tcId: true, platform: true, site: true, script: { select: { testCaseId: true } } },
  });
  const busy = new Set(
    (
      await prisma.aiJob.findMany({
        where: { projectId, kind: "WRITE_SCRIPT", status: { in: ["QUEUED", "RUNNING"] } },
        select: { input: true },
      })
    ).map((job) => (job.input as { testCaseId?: string } | null)?.testCaseId),
  );

  const batchId = randomUUID();
  const result: ScriptBatchResult = { batchId, queued: [], skipped: [] };
  for (const testCase of cases) {
    const skip = (reason: string) => result.skipped.push({ tcId: testCase.tcId, reason });
    if (!(AUTOMATABLE_PLATFORMS as readonly string[]).includes(testCase.platform)) {
      skip(`${PLATFORM_LABELS[testCase.platform]} cases cannot be automated yet`);
    } else if (input.skipScripted && testCase.script) {
      skip("already has a script");
    } else if (busy.has(testCase.id)) {
      skip("The AI is already writing its script");
    } else if (!environmentBaseUrl(env, baseUrlKind(testCase))) {
      skip(`${env.name} has no ${baseUrlKind(testCase)} base URL`);
    } else {
      await startScriptWriting(testCase.id, user, {
        environmentId: input.environmentId,
        startPath: input.startPath,
        instructions: input.instructions,
        autoSave: input.autoSave,
        batchId,
      });
      result.queued.push({ tcId: testCase.tcId });
    }
  }
  return result;
}

/** Recent script-writing jobs in a project, newest first, with their cases. */
export async function listScriptJobs(projectId: string): Promise<ScriptJobRow[]> {
  await sweepInterrupted({ projectId, kind: "WRITE_SCRIPT" });
  const jobs = await prisma.aiJob.findMany({
    where: {
      projectId,
      kind: "WRITE_SCRIPT",
      createdAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const caseIds = jobs.map((job) => (job.input as { testCaseId?: string } | null)?.testCaseId);
  const cases = await prisma.testCase.findMany({
    where: { id: { in: caseIds.filter((id): id is string => Boolean(id)) } },
    select: { id: true, tcId: true, title: true },
  });
  const byId = new Map(cases.map((c) => [c.id, c]));

  return jobs.map((job) => {
    const input = (job.input ?? {}) as { testCaseId?: string; batchId?: string };
    const result = job.result as ScriptWritingResult | null;
    return {
      jobId: job.id,
      batchId: input.batchId ?? null,
      status: job.status,
      progressDone: job.progressDone,
      progressTotal: job.progressTotal,
      outcome: job.status === "SUCCEEDED" ? (result?.outcome ?? null) : null,
      saved: Boolean(result?.saved),
      error: job.error,
      createdAt: job.createdAt.toISOString(),
      testCase: (input.testCaseId && byId.get(input.testCaseId)) || null,
    };
  });
}

/** Stop the cases of a batch that have not started. */
export async function stopScriptBatch(projectId: string, batchId: string) {
  return stopQueuedJobs({
    projectId,
    kind: "WRITE_SCRIPT",
    input: { path: ["batchId"], equals: batchId },
  });
}

/** The newest script-writing job for a case, for the test case page. */
/**
 * The newest script-writing job that finished, for "Keep trying" after a
 * later job broke (the runner was unreachable, the server restarted): its
 * script is still the best place to pick up from.
 */
export async function getLastFinishedScriptJob(testCaseId: string) {
  return prisma.aiJob.findFirst({
    where: {
      kind: "WRITE_SCRIPT",
      status: "SUCCEEDED",
      input: { path: ["testCaseId"], equals: testCaseId },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
}

/**
 * Clear the AI's script-writing history on a case, taking it back to "not
 * automated". The script checks it ran stay listed under Automation → Runs.
 * Refused while a job for the case is still queued or running.
 */
export async function discardScriptJobs(testCaseId: string) {
  const where = { kind: "WRITE_SCRIPT" as const, input: { path: ["testCaseId"], equals: testCaseId } };
  const active = await prisma.aiJob.count({ where: { ...where, status: { in: ["QUEUED", "RUNNING"] } } });
  if (active > 0) throw badRequest("The AI is still writing this script. Wait for it to finish first.");
  const { count } = await prisma.aiJob.deleteMany({ where });
  return { discarded: count };
}

/**
 * "Save script & report result": put the AI's passing script on the case
 * and record the pass it already had as the case's result — no second run.
 */
export async function saveScriptAndReport(testCaseId: string, jobId: string, user: SessionUser): Promise<AiJobDto> {
  const job = await prisma.aiJob.findUnique({
    where: { id: jobId },
    select: { kind: true, status: true, result: true },
  });
  const result = job?.result as ScriptWritingResult | null | undefined;
  if (!job || job.kind !== "WRITE_SCRIPT" || !result || result.testCaseId !== testCaseId) throw notFound("Job");
  if (job.status !== "SUCCEEDED" || result.outcome !== "passed") {
    throw badRequest("Only a script that passed can be saved with its result.");
  }
  if (result.recordedExecutionId) throw badRequest("This result is already reported on the test case.");
  // The try that ran this very script and passed.
  const passing = [...result.attempts]
    .reverse()
    .find((a) => a.status === "PASSED" && a.code.trim() === result.code.trim());
  if (!passing) throw badRequest("The passing check for this script is gone; run the case instead.");

  const { executionId } = await recordScriptCheckPass(passing.runId, testCaseId, result.code, user);
  await saveAutomationScript(testCaseId, user.id, result.code, { verified: true });
  await prisma.aiJob.update({
    where: { id: jobId },
    data: { result: { ...result, saved: true, recordedExecutionId: executionId } },
  });
  return getJob(jobId);
}

export async function getLatestScriptJob(testCaseId: string) {
  return prisma.aiJob.findFirst({
    where: {
      kind: "WRITE_SCRIPT",
      input: { path: ["testCaseId"], equals: testCaseId },
      // A job stopped (or lost to a restart) while it waited never ran: it
      // has nothing to show, and is no failure of this case.
      NOT: { status: "FAILED", startedAt: null },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
}

// ---------------------------------------------------------------------------
// Explaining a failure
// ---------------------------------------------------------------------------

const TRIAGE_SYSTEM = `You are a senior QA engineer reviewing an automated black-box test that did not pass. You decide why, so the right person acts on it.

Categories:
- "product_bug": the application does not do what the test case expects.
- "script_issue": the script is wrong — a locator, a step, timing, a wrong path or a typo — and the application may well be fine.
- "environment": the environment is at fault — down, slow, wrong data, an expired account, a certificate.
- "unclear": the evidence does not settle it; say what would.

Be concrete and brief; QA and developers read this. Always write in English, whatever language the application or its pages are in. Never call something a product bug just because an assertion failed — check the screenshot, the page outline and any failed requests for what actually happened. A failed request is strong evidence: 401/403 points at the account, 423/429 at a lockout or rate limit, 5xx at the environment or a server bug. When passing scripts from other cases are given, a step this script does differently from them — logging in, opening a form, creating a record — is a likely script_issue, and a corrected script should do it their way.

Answer with a \`\`\`json block:
{"category": "...", "summary": "one sentence", "explanation": "two to five sentences", "bugReport": {"title": "...", "steps": "...", "expected": "...", "actual": "..."} or null}
Include bugReport only for product_bug. For script_issue, also add the complete corrected script in a \`\`\`ts block after the JSON (only the body of the test, as before).`;

const triageSchema = z.object({
  category: z.enum(TRIAGE_CATEGORIES).catch("unclear"),
  summary: z.string().min(1),
  explanation: z.string().catch(""),
  bugReport: z
    .object({
      title: z.string(),
      steps: z.string().catch(""),
      expected: z.string().catch(""),
      actual: z.string().catch(""),
    })
    .nullable()
    .catch(null),
});

/** A failed result to explain, checked that it still is one. */
async function loadTriageItem(itemId: string) {
  const item = await prisma.testRunItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      status: true,
      code: true,
      error: true,
      log: true,
      run: { select: { projectId: true, environmentName: true } },
      testCase: {
        select: {
          id: true,
          projectId: true,
          moduleId: true,
          tcId: true,
          title: true,
          preconditions: true,
          steps: true,
          expectedResult: true,
          platform: true,
          site: true,
          module: { select: { name: true } },
        },
      },
    },
  });
  if (!item) throw notFound("Run item");
  const testCase = item.testCase;
  if (!testCase) throw badRequest("Only a test case's result can be explained.");
  if (item.status !== "FAILED" && item.status !== "ERROR") {
    throw badRequest("Only failed results can be explained.");
  }
  return { item, testCase };
}

export async function startTriage(itemId: string, user: SessionUser): Promise<AiJobDto> {
  const { item } = await loadTriageItem(itemId);
  return enqueueJob({
    projectId: item.run.projectId,
    kind: "TRIAGE_FAILURE",
    userId: user.id,
    input: { runItemId: item.id },
  });
}

defineJob("TRIAGE_FAILURE", async (job) => {
  const { item, testCase } = await loadTriageItem((job.input as { runItemId: string }).runItemId);
  return async ({ token, progress, throwIfCancelled, signal }) => {
    await progress(0, 1);
    const evidence = await readItemEvidence(item.id);
    const references = await findReferenceScripts(testCase);
    const apiSpec = await findApiSpecSections(testCase);
    const helpers = await scriptHelpersCode(item.run.projectId);
    const reply = await askClaude({
      token,
      signal,
      system: TRIAGE_SYSTEM,
      images: evidence.screenshot ? [evidence.screenshot] : undefined,
      prompt: `${withHelpers(helpers)}${withApiSpec(apiSpec)}${withReferences(references)}${describeCase(testCase)}

Environment: ${item.run.environmentName}

Script that ran:
\`\`\`ts
${item.code}
\`\`\`

Result: ${item.status}${item.status === "ERROR" ? " (the script itself failed to run)" : ""}
Error:
${item.error ?? "(none reported)"}
${item.log ? `\nConsole output:\n${item.log.slice(-3000)}\n` : ""}
${evidence.screenshot ? "A screenshot of the page at the end of the test is attached.\n" : ""}${describeFailedRequests(evidence.failedRequests)}
${describePage(evidence.snapshot, "at the end of the test")}`,
    });

    const parsed = triageSchema.safeParse(parseJsonBlock(reply));
    if (!parsed.success) throw new AiError("The AI's answer did not contain a readable verdict.");
    const fixedCode = parsed.data.category === "script_issue" ? parseCodeReply(reply) : null;

    const triage: Omit<RunTriageDto, "triagedAt"> = {
      ...parsed.data,
      fixedCode,
      bugReport: parsed.data.category === "product_bug" ? parsed.data.bugReport : null,
      references: references.map(asReference),
    };
    throwIfCancelled();
    await prisma.testRunItem.update({
      where: { id: item.id },
      data: { triage, triagedAt: new Date() },
    });
    await progress(1, 1);
    return `${testCase.tcId}: ${triage.summary}`;
  };
});

/** Explain every failure in a run that has not been explained yet. */
export async function startRunTriage(runId: string, user: SessionUser) {
  const pending = await prisma.testRunItem.findMany({
    where: { runId, status: { in: ["FAILED", "ERROR"] }, triagedAt: null },
    orderBy: { position: "asc" },
    select: { id: true },
  });
  if (pending.length === 0) throw badRequest("Every failure in this run is already explained.");
  const jobs = [];
  for (const item of pending) jobs.push(await startTriage(item.id, user));
  return jobs;
}
