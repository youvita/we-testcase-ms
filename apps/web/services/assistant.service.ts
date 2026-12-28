import { prisma } from "@/lib/prisma";
import { streamClaude, type ClaudeImage, type StreamMessage } from "@/lib/claude";
import { ROLE_LABELS } from "@/lib/constants";
import { canAnswerPo } from "@/lib/permissions";
import { hasProjectAccess, hasTestCaseAccess, projectAccessWhere } from "@/lib/project-access";
import type { SessionUser } from "@/lib/session";
import {
  gettingStartedText,
  type AssistantEvent,
  type AssistantInput,
  type AssistantRef,
  type ScriptWritingResult,
} from "@wetestcase/dto";
import { errorHeadline } from "@/utils/error-line";
import { summariseFailure } from "@/utils/playwright-failure";

import { readFile } from "node:fs/promises";

import { resolveStoredPath } from "./attachment.service";
import { buildChatContext } from "./ai-chat.service";
import { describeFailedRequests, describePage, getLastFinishedScriptJob } from "./ai-scripts.service";
import { scriptHelpersCode } from "./script-helpers.service";
import { requireClaudeToken } from "./claude-connection.service";
import { getRunArtifact, getTestRun, readItemEvidence } from "./test-run.service";

/**
 * Ask AI, on every page: one assistant that knows where the person is — the
 * test case they have open, the run they are looking at, the project, or all
 * their projects on the dashboard — and can propose changes.
 *
 * It never changes anything itself. The Claude bridge runs without tools, so
 * the model proposes an action as an ```action block in its answer; the panel
 * shows it as a card, and only the person's Confirm sends it — to the same API
 * route the app's own button uses, with the same permission checks.
 */

const clip = (text: string | null | undefined, max: number) => {
  const value = (text ?? "").trim();
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max)}…` : value;
};
const indent = (text: string, pad = "    ") => text.replace(/\n/g, `\n${pad}`);
const day = (date: Date | null | undefined) => (date ? date.toISOString().slice(0, 10) : "");

/** Test cases listed in a project's context; past this, a count. */
const CASE_INDEX_LIMIT = 800;
/** Requirements listed when not on the Requirements page. */
const REQUIREMENT_INDEX_LIMIT = 400;
/** Requirements' text goes in with them up to this size; past it, titles only. */
const REQUIREMENT_TEXT_CHARS = 60_000;

/** Where the person is, read from the page's path. */
export type AssistantPage = {
  path: string;
  projectId: string | null;
  testCaseId: string | null;
  runId: string | null;
  section: "dashboard" | "projects" | "users" | "project" | "test-cases" | "test-case" | "requirements" | "automation" | "run" | "environments" | "failed" | "other";
};

export function readPage(path: string): AssistantPage {
  const clean = path.split(/[?#]/)[0] ?? "";
  const project = /\/projects\/([^/]+)(?:\/(.*))?$/.exec(clean);
  const base = { path: clean, projectId: null, testCaseId: null, runId: null };
  if (!project) {
    if (/\/dashboard\/?$/.test(clean)) return { ...base, section: "dashboard" };
    if (/\/projects\/?$/.test(clean)) return { ...base, section: "projects" };
    if (/\/admin\/users\/?$/.test(clean)) return { ...base, section: "users" };
    return { ...base, section: "other" };
  }
  const projectId = project[1]!;
  const rest = project[2] ?? "";
  const testCase = /^test-cases\/(?!trash)([^/]+)/.exec(rest);
  if (testCase) return { ...base, projectId, testCaseId: testCase[1]!, section: "test-case" };
  const run = /^automation\/runs\/([^/]+)/.exec(rest);
  if (run) return { ...base, projectId, runId: run[1]!, section: "run" };
  const section = rest.split("/")[0] ?? "";
  const known = ["test-cases", "requirements", "automation", "environments", "failed"] as const;
  return {
    ...base,
    projectId,
    section: (known as readonly string[]).includes(section) ? (section as AssistantPage["section"]) : "project",
  };
}

/** Links for codes the answer may cite: [TC-12] opens the case, [F1-03] the requirement. */
type Links = Record<string, string>;

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

async function projectsContext(user: SessionUser): Promise<string> {
  const projects = await prisma.project.findMany({
    where: projectAccessWhere(user),
    orderBy: { name: "asc" },
    select: { id: true, name: true, status: true },
  });
  if (!projects.length) return "They have no projects yet.";
  const ids = projects.map((project) => project.id);
  const [statuses, runs] = await Promise.all([
    prisma.testCase.groupBy({
      by: ["projectId", "status"],
      where: { projectId: { in: ids }, deletedAt: null },
      _count: { _all: true },
    }),
    prisma.testRun.findMany({
      where: { projectId: { in: ids } },
      orderBy: { createdAt: "desc" },
      distinct: ["projectId"],
      select: { projectId: true, createdAt: true, status: true },
    }),
  ]);
  const lines = ["Projects they can open:"];
  for (const project of projects) {
    const counts = statuses.filter((row) => row.projectId === project.id);
    const total = counts.reduce((sum, row) => sum + row._count._all, 0);
    const of = (status: string) => counts.find((row) => row.status === status)?._count._all ?? 0;
    const lastRun = runs.find((run) => run.projectId === project.id);
    lines.push(
      `- ${project.name} (id ${project.id}, ${project.status.toLowerCase()}): ${total} test cases — ${of("PASSED")} passed, ${of("FAILED")} failed, ${of("BLOCKED")} blocked, ${of("NOT_RUN")} not run` +
        (lastRun ? `; last automation run ${day(lastRun.createdAt)} (${lastRun.status.toLowerCase()})` : ""),
    );
  }
  return lines.join("\n");
}

async function projectContext(projectId: string, page: AssistantPage, links: Links): Promise<string> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      name: true,
      description: true,
      platforms: true,
      productOwner: { select: { name: true } },
      _count: { select: { members: true } },
    },
  });
  if (!project) return "";
  const [modules, cases, environments, runs, documents, pendingDrafts] = await Promise.all([
    prisma.module.findMany({ where: { projectId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.testCase.findMany({
      where: { projectId },
      orderBy: { tcId: "asc" },
      select: {
        id: true,
        tcId: true,
        title: true,
        status: true,
        priority: true,
        signedOffAt: true,
        latestFromClient: true,
        module: { select: { name: true } },
      },
    }),
    prisma.runEnvironment.findMany({ where: { projectId }, select: { name: true } }),
    prisma.testRun.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, createdAt: true, status: true, environmentName: true, items: { select: { status: true } } },
    }),
    prisma.requirementDoc.count({ where: { projectId } }),
    prisma.testCaseDraft.count({ where: { projectId, status: "PENDING" } }),
  ]);

  // App paths; the panel opens them with the router, which adds any base path.
  const base = `/projects/${projectId}`;
  for (const tc of cases) links[tc.tcId] = `${base}/test-cases/${tc.id}`;

  const out = [
    `## Project: ${project.name} (id ${projectId})`,
    project.description ? clip(project.description, 600) : "",
    `Platforms: ${project.platforms.join(", ")}. Environments: ${environments.map((env) => env.name).join(", ") || "none"}.`,
    `PO: ${project.productOwner?.name ?? "none chosen"}. People in charge: ${project._count.members}. Requirement documents: ${documents}. Drafts waiting in Review drafts: ${pendingDrafts}.`,
    "",
    "Modules (name — id, for creating a test case):",
    ...modules.map((mod) => `- ${mod.name} — ${mod.id}`),
    "",
    `Test cases (${cases.length}) — TC ID | id | module | title | status | priority${cases.length > CASE_INDEX_LIMIT ? ` (first ${CASE_INDEX_LIMIT})` : ""}:`,
    ...cases
      .slice(0, CASE_INDEX_LIMIT)
      .map(
        (tc) =>
          `- ${tc.tcId} | ${tc.id} | ${tc.module.name} | ${clip(tc.title, 140)} | ${tc.status}${tc.latestFromClient ? " (client's result)" : ""}${tc.signedOffAt && tc.status === "NOT_RUN" ? " (ready to test)" : ""} | ${tc.priority}`,
      ),
  ];

  if (runs.length) {
    out.push("", "Recent automation runs:");
    for (const run of runs) {
      const count = (status: string) => run.items.filter((item) => item.status === status).length;
      out.push(
        `- ${day(run.createdAt)} run ${run.id} on ${run.environmentName ?? "—"}: ${run.status.toLowerCase()}, ${run.items.length} cases — ${count("PASSED")} passed, ${count("FAILED")} failed, ${count("ERROR")} errors`,
      );
    }
  }

  // The requirements: in full on their own page, as a list elsewhere.
  const requirements = await prisma.requirement.findMany({
    where: { projectId, status: "ACTIVE" },
    orderBy: [{ docId: "asc" }, { position: "asc" }],
    select: {
      id: true,
      code: true,
      title: true,
      description: true,
      acceptanceCriteria: true,
      openQuestions: true,
      verifiedAt: true,
      _count: { select: { testCases: true } },
    },
  });
  for (const requirement of requirements) {
    links[requirement.code] ??= `${base}/requirements?tab=requirements&focus=${requirement.id}`;
  }
  if (page.section === "requirements") {
    out.push("", await buildChatContext(projectId));
  } else if (requirements.length) {
    const shown = requirements.slice(0, REQUIREMENT_INDEX_LIMIT);
    const index = shown.map(
      (req) =>
        `- ${req.code} | ${req.id} | ${clip(req.title, 120)} | ${req.verifiedAt ? "verified" : "not verified"} | ${req._count.testCases}`,
    );
    // Their text too when it fits, so test cases written here come from what
    // the requirement says rather than from the title alone.
    const withText = shown.map((req, i) =>
      [
        index[i],
        req.description ? `    Description: ${clip(req.description, 1500)}` : "",
        req.acceptanceCriteria ? `    Acceptance criteria: ${clip(req.acceptanceCriteria, 1500)}` : "",
        req.openQuestions?.trim() ? `    Open questions: ${clip(req.openQuestions, 600)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    const full = withText.join("\n").length <= REQUIREMENT_TEXT_CHARS;
    out.push(
      "",
      `Requirements (${requirements.length}) — code | id | title | verified | test cases${requirements.length > REQUIREMENT_INDEX_LIMIT ? ` (first ${REQUIREMENT_INDEX_LIMIT})` : ""}${full ? ", each with its text" : " (titles only: the text is too long to include here — it is on the Requirements page)"}:`,
      ...(full ? withText : index),
    );
  }
  return out.filter((line) => line !== "").join("\n").replace(/\n(?=## |Modules|Test cases|Recent|Requirements)/g, "\n\n");
}

async function testCaseContext(testCaseId: string): Promise<string> {
  const tc = await prisma.testCase.findUnique({
    where: { id: testCaseId },
    select: {
      id: true,
      tcId: true,
      title: true,
      subModule: true,
      preconditions: true,
      steps: true,
      expectedResult: true,
      openQuestions: true,
      status: true,
      priority: true,
      testType: true,
      polarity: true,
      platform: true,
      fixStatus: true,
      signedOffAt: true,
      module: { select: { id: true, name: true } },
      requirements: { select: { requirement: { select: { code: true, title: true } } } },
      script: { select: { testCaseId: true } },
      executions: {
        orderBy: { executedAt: "desc" },
        take: 6,
        select: {
          status: true,
          actualResult: true,
          comment: true,
          executedAt: true,
          environmentName: true,
          clientTester: true,
          tester: { select: { name: true } },
        },
      },
      comments: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: { body: true, createdAt: true, author: { select: { name: true } } },
      },
    },
  });
  if (!tc) return "";
  const out = [
    `## The test case they have open: ${tc.tcId} — ${tc.title}`,
    `id ${tc.id} · module ${tc.module.name} (id ${tc.module.id})${tc.subModule ? ` › ${tc.subModule}` : ""} · ${tc.testType}${tc.polarity ? ` · ${tc.polarity}` : ""} · ${tc.priority} priority · ${tc.platform} · status ${tc.status}${tc.fixStatus ? ` · developer: ${tc.fixStatus}` : ""}${tc.signedOffAt ? " · signed off" : ""}${tc.script ? " · has an automation script" : ""}`,
  ];
  if (tc.requirements.length) {
    out.push(`Verifies: ${tc.requirements.map(({ requirement }) => `[${requirement.code}] ${requirement.title}`).join("; ")}`);
  }
  for (const [label, value] of [
    ["Preconditions", tc.preconditions],
    ["Steps", tc.steps],
    ["Expected result", tc.expectedResult],
    ["Open questions", tc.openQuestions],
  ] as const) {
    if (value) out.push(`${label}:\n    ${indent(clip(value, 4000))}`);
  }
  if (tc.executions.length) {
    out.push("Results, newest first:");
    for (const execution of tc.executions) {
      const who = execution.clientTester ? `${execution.clientTester} (client)` : execution.tester.name;
      out.push(
        `- ${day(execution.executedAt)} ${execution.status} by ${who}${execution.environmentName ? ` on ${execution.environmentName}` : ""}` +
          (execution.actualResult ? `\n    Actual: ${indent(clip(execution.actualResult, 1200))}` : "") +
          (execution.comment ? `\n    Comment: ${indent(clip(execution.comment, 600))}` : ""),
      );
    }
  }
  if (tc.comments.length) {
    out.push("Discussion, newest first:");
    for (const comment of tc.comments) {
      out.push(`- ${day(comment.createdAt)} ${comment.author.name}: ${indent(clip(comment.body, 600))}`);
    }
  }
  return out.join("\n");
}

async function runContext(runId: string): Promise<string> {
  const run = await getTestRun(runId);
  const failed = run.items.filter((item) => item.status === "FAILED" || item.status === "ERROR");
  const out = [
    `## The automation run they have open (id ${run.id}): ${run.status.toLowerCase()}, ${run.items.length} cases, ${failed.length} failed or errored`,
  ];
  for (const item of failed.slice(0, 40)) {
    const what = item.error ? summariseFailure(item.error, item.code ?? "").actualResult : "No error recorded.";
    out.push(
      `- ${item.testCase?.tcId ?? "Explore"}${item.testCase ? ` (id ${item.testCase.id}) ${item.testCase.title}` : ""}: ${item.status}${item.draft ? ", draft script" : ""}${item.executionId ? ", recorded on the case" : ", not recorded on the case"}\n    ${indent(clip(what, 800))}`,
    );
  }
  return out.join("\n");
}

type PickedLines = { from: number; to: number } | undefined;
type CaseText = { preconditions: string | null; steps: string | null; expectedResult: string | null };

/** A case's preconditions, steps and expected result. */
function caseTextLines(tc: CaseText): string[] {
  const out: string[] = [];
  for (const [label, value] of [
    ["Preconditions", tc.preconditions],
    ["Steps", tc.steps],
    ["Expected result", tc.expectedResult],
  ] as const) {
    if (value) out.push(`${label}:\n    ${indent(clip(value, 3000))}`);
  }
  return out;
}

/** A script with line numbers, the picked lines marked ">". */
function numberedScript(code: string, lines: PickedLines): string {
  const numbered = code
    .split("\n")
    .map((line, index) => {
      const number = index + 1;
      const picked = lines && number >= lines.from && number <= lines.to;
      return `${picked ? ">" : " "}${String(number).padStart(4)} | ${line}`;
    })
    .join("\n");
  // Cut, not trimmed: the first line keeps its padding.
  return numbered.length > 40_000 ? `${numbered.slice(0, 40_000)}\n… (cut)` : numbered;
}

/**
 * What a run result shows of a failure: the error, the console, failed
 * requests, the page outline and a screenshot (the picked one, else the last).
 */
async function failureEvidence(
  item: { id: string; error: string | null; log: string | null; code: string | null },
  images: ClaudeImage[],
  shot?: number,
): Promise<string[]> {
  const out: string[] = [];
  const code = item.code ?? "";
  const evidence = await readItemEvidence(item.id);
  if (item.error) {
    out.push(`In plain words: ${summariseFailure(item.error, code).actualResult}`);
    out.push(`Error:\n${clip(item.error, 6000)}`);
  }
  if (item.log) out.push(`Console output (end):\n${item.log.slice(-2000)}`);
  const requests = describeFailedRequests(evidence.failedRequests);
  if (requests) out.push(requests.trim());
  out.push(describePage(evidence.snapshot, "at the end of the test"));

  let image = evidence.screenshot;
  if (shot !== undefined) {
    const artifact = await getRunArtifact(item.id, shot).catch(() => null);
    const bytes = artifact?.kind === "screenshot" ? await readFile(resolveStoredPath(artifact.path)).catch(() => null) : null;
    if (artifact && bytes) image = { mediaType: artifact.mimeType, data: bytes.toString("base64") };
  }
  if (image && images.length < 3) {
    images.push(image);
    out.push("A screenshot of it is attached.");
  }
  return out;
}

type RunItemRef = Extract<AssistantRef, { kind: "run-item" }>;
type AiScriptRef = Extract<AssistantRef, { kind: "ai-script" }>;

/** A run result they picked: the whole of it, its screenshot, or lines of its script. */
async function runItemSelected(ref: RunItemRef, user: SessionUser, images: ClaudeImage[]): Promise<string | null> {
  const item = await prisma.testRunItem.findUnique({
    where: { id: ref.itemId },
    select: {
      id: true,
      status: true,
      code: true,
      error: true,
      log: true,
      draft: true,
      run: { select: { projectId: true, environmentName: true } },
      testCase: {
        select: {
          id: true,
          tcId: true,
          title: true,
          preconditions: true,
          steps: true,
          expectedResult: true,
          script: { select: { code: true } },
        },
      },
    },
  });
  if (!item || !(await hasProjectAccess(item.run.projectId, user))) return null;
  const tc = item.testCase;
  const code = item.code ?? "";
  const out = [
    `## Selected: ${ref.label} — ${tc ? `${tc.tcId} (id ${tc.id}) ${tc.title}` : "an exploration"}, ${item.status} on ${item.run.environmentName ?? "—"}${item.draft ? " (a draft script, never passed yet)" : ""}`,
  ];
  if (ref.lines) out.push(`They picked lines ${ref.lines.from}–${ref.lines.to} of the script (marked ">").`);
  if (ref.focus === "screenshot") out.push("They picked the screenshot (attached).");
  if (tc) out.push(...caseTextLines(tc));
  out.push(`Script that ran (line | code):\n\`\`\`\n${numberedScript(code, ref.lines)}\n\`\`\``);
  if (tc?.script && tc.script.code.trim() !== code.trim()) {
    out.push("The case's saved script has changed since this run.");
  }
  // In scope in every script of the project: a corrected script calls them, never redefines them.
  const helpers = await scriptHelpersCode(item.run.projectId);
  if (helpers) {
    out.push(`The project's shared helpers, put before every script by the runner (already in scope; a corrected script calls them, never redefines them):\n\`\`\`ts\n${helpers}\n\`\`\``);
  }
  out.push(...(await failureEvidence(item, images, ref.focus === "screenshot" ? ref.shot : undefined)));
  return out.join("\n\n");
}

const SCRIPT_OUTCOMES: Record<ScriptWritingResult["outcome"], string> = {
  passed: "the script passes",
  product_bug: "the script works — the product does not meet the expected result",
  needs_info: "the AI needs something from QA to finish",
  failing: "still failing after three tries",
};

/**
 * What the AI made of writing a case's script ("Write with AI" on the
 * Automation card): its outcome and notes, its tries, the script it wrote,
 * and the last try's failure. Says which job "keep trying" picks up from.
 */
async function aiScriptSelected(ref: AiScriptRef, user: SessionUser, images: ClaudeImage[]): Promise<string | null> {
  const job = await prisma.aiJob.findUnique({
    where: { id: ref.jobId },
    select: { id: true, kind: true, status: true, error: true, projectId: true, input: true, result: true },
  });
  if (!job || job.kind !== "WRITE_SCRIPT" || !(await hasProjectAccess(job.projectId, user))) return null;
  const input = (job.input ?? {}) as { testCaseId?: string; instructions?: string };
  const result = job.result as ScriptWritingResult | null;
  const testCaseId = result?.testCaseId ?? input.testCaseId;
  const tc = testCaseId
    ? await prisma.testCase.findUnique({
        where: { id: testCaseId },
        select: {
          id: true,
          tcId: true,
          title: true,
          preconditions: true,
          steps: true,
          expectedResult: true,
          script: { select: { code: true } },
        },
      })
    : null;
  if (!tc) return null;

  const out = [`## Selected: ${ref.label} — the AI writing the script of ${tc.tcId} (id ${tc.id}) ${tc.title}`];
  if (job.status === "QUEUED" || job.status === "RUNNING") out.push("The AI is still working on it.");
  else if (job.status === "FAILED") out.push(`The job stopped before it finished: ${clip(job.error, 600) || "no reason recorded"}.`);
  else if (result) out.push(`Outcome: ${SCRIPT_OUTCOMES[result.outcome]}.${result.notes ? `\nThe AI's notes: ${indent(clip(result.notes, 3000))}` : ""}`);
  if (input.instructions) out.push(`What QA asked for when starting it:\n    ${indent(clip(input.instructions, 2000))}`);
  out.push(...caseTextLines(tc));

  const attempts = result?.attempts ?? [];
  if (attempts.length) {
    out.push(
      "Its tries, in order:\n" +
        attempts
          .map(
            (attempt, index) =>
              `- ${index + 1}. ${attempt.status}${attempt.earlier ? " (an earlier round's, picked up from)" : ""}${attempt.change ? ` — ${clip(attempt.change, 200)}` : ""}${attempt.error ? `\n    ${indent(clip(errorHeadline(attempt.error), 300))}` : ""}`,
          )
          .join("\n"),
    );
  }
  const code = result?.code ?? "";
  if (code) {
    if (ref.lines) out.push(`They picked lines ${ref.lines.from}–${ref.lines.to} of the AI's script (marked ">").`);
    out.push(`The script the AI wrote (line | code):\n\`\`\`\n${numberedScript(code, ref.lines)}\n\`\`\``);
    out.push(
      tc.script?.code.trim() === code.trim()
        ? "It is the script saved on the case."
        : tc.script
          ? "The case's saved script is a different one."
          : "The case has no saved script yet.",
    );
  }

  // The last try, as it ran: its failure and what the page showed.
  const last = attempts.at(-1);
  if (last && last.status !== "PASSED") {
    // This case's own item: in a scenario the steps before it ran in the same check.
    const item = await prisma.testRunItem.findFirst({
      where: { runId: last.runId, testCaseId: tc.id },
      select: { id: true, error: true, log: true, code: true },
    });
    if (item) {
      out.push("Its last try, as it ran:");
      out.push(...(await failureEvidence(item, images)));
    }
  }

  // "Keep trying" picks up from a finished job; one that broke, from the last that finished.
  const resumeFrom = job.status === "SUCCEEDED" ? job.id : (await getLastFinishedScriptJob(tc.id))?.id;
  out.push(
    resumeFrom
      ? `To send the AI back to it with what they tell you, use keep_trying with testCaseId "${tc.id}" and jobId "${resumeFrom}".`
      : "No try of it has finished, so keep_trying cannot pick it up; they start again with \"Write with AI\" on the Automation card.",
  );
  return out.join("\n\n");
}

type TestCaseRef = Extract<AssistantRef, { kind: "test-case" }>;

const CASE_FIELDS = {
  preconditions: "Preconditions",
  steps: "Steps",
  expectedResult: "Expected result",
  requirements: "the requirements it verifies",
} as const;

/**
 * A test case they picked, or one part of it: its text as stored (what
 * update_test_case replaces), and the requirements it verifies, to write
 * changes from.
 */
async function testCaseSelected(ref: TestCaseRef, user: SessionUser): Promise<string | null> {
  if (!(await hasTestCaseAccess(ref.testCaseId, user))) return null;
  const tc = await prisma.testCase.findUnique({
    where: { id: ref.testCaseId },
    select: {
      id: true,
      tcId: true,
      title: true,
      preconditions: true,
      steps: true,
      expectedResult: true,
      openQuestions: true,
      requirements: {
        select: {
          requirement: {
            select: { id: true, code: true, title: true, description: true, acceptanceCriteria: true, openQuestions: true },
          },
        },
      },
    },
  });
  if (!tc) return null;
  const out = [`## Selected: ${ref.label} — test case ${tc.tcId} (id ${tc.id}) ${tc.title}`];
  out.push(
    ref.field
      ? `They picked its ${CASE_FIELDS[ref.field]}. Answer about that part; to change it, use update_test_case with testCaseId "${tc.id}" and only the fields that change.`
      : `They picked the whole test case. To change it, use update_test_case with testCaseId "${tc.id}" and only the fields that change.`,
  );
  const fields = [
    ["preconditions", "Preconditions", tc.preconditions],
    ["steps", "Steps", tc.steps],
    ["expectedResult", "Expected result", tc.expectedResult],
  ] as const;
  for (const [key, label, value] of fields) {
    if (ref.field && ref.field !== "requirements" && ref.field !== key) continue;
    out.push(`${label}${ref.field === key ? " (picked)" : ""}, as stored:\n    ${value ? indent(clip(value, 6000)) : "(empty)"}`);
  }
  if (tc.openQuestions) out.push(`Its own open questions:\n    ${indent(clip(tc.openQuestions, 2000))}`);
  if (tc.requirements.length) {
    out.push(
      "The requirements it verifies — write changes from their text, never from what such a feature usually does:\n" +
        tc.requirements
          .map(({ requirement: r }) =>
            [
              `- [${r.code}] (id ${r.id}) ${r.title}`,
              r.description && `    Description: ${indent(clip(r.description, 2500), "      ")}`,
              r.acceptanceCriteria && `    Acceptance criteria: ${indent(clip(r.acceptanceCriteria, 2500), "      ")}`,
              r.openQuestions && `    Open questions: ${indent(clip(r.openQuestions, 1500), "      ")}`,
            ]
              .filter(Boolean)
              .join("\n"),
          )
          .join("\n"),
    );
  } else if (ref.field === "requirements") {
    out.push("It verifies no requirements yet.");
  }
  return out.join("\n\n");
}

/**
 * What the person picked on the page (a failed result, its screenshot, lines
 * of its script, the AI's work on a script, or a test case or part of it), with everything "Ask AI why"
 * used to read: the case, the script with line numbers, the error, the page
 * outline, failed requests and the screenshot.
 */
export async function selectedContext(refs: AssistantRef[], user: SessionUser) {
  const parts: string[] = [];
  const images: ClaudeImage[] = [];
  for (const ref of refs) {
    const text =
      ref.kind === "ai-script"
        ? await aiScriptSelected(ref, user, images)
        : ref.kind === "test-case"
          ? await testCaseSelected(ref, user)
          : await runItemSelected(ref, user, images);
    if (text) parts.push(text);
  }
  return { text: parts.join("\n\n"), images };
}

const SYSTEM = `You are the AI assistant built into WeTestCase, a test-case management app. You are opened from any page, and you know which page the person is on. People asking are Admins, POs, QA and developers. An Admin runs the system: users and every project. The PO role (product owner; also for the PM and the QA Lead) verifies requirements, answers questions and accepts drafts, on the projects they are in; an Admin can do that too. Call someone "the PO of this project" only when the project names them as its product owner.

How the app works, to explain what someone can do:
- A project has modules, test cases (TC ID, steps, expected result, priority, status Passed / Failed / Blocked / Not Run) and results recorded on them, with comments and questions for the PO.
- Requirements are read by AI from uploaded PRD/FRD documents (or an IA sheet); a PO verifies them; drafts written from them wait in Review drafts, where a PO accepts them.
- Automation: test cases can have Playwright scripts, run on an environment from the Automation page; failures show on the run page with "Ask AI why".
- "Ready to test" lists Not Run cases that QA signed off. Excel → For the client gives the UAT checklist; the client's results are imported back.

Answering:
- Answer from the data below. If it does not hold the answer, say so plainly; never invent test cases, IDs, results or requirements.
- Cite test cases by TC ID and requirements by code in [brackets], e.g. [TC-12], [F1-03]: they become links.
- Be brief. Lead with the answer. Use short paragraphs, "- " lists and **bold** only — no tables or code blocks (except action blocks). Reply in the language the question is asked in.

New to the app: when they ask how to start, what to do first, what to do next, or for the steps — about using WeTestCase, not about testing a feature — walk them through "Getting started" below, for their role, in order. Give each step in the words written there — do not shorten or merge them. On a project, check each step against the data (environments, requirement documents, requirements verified, drafts waiting, test cases, results) and mark it done or not yet; then say which step is next and give an open action to the page where it is done. Elsewhere, list the steps and point to the first. Steps another role does, say who does them.

When they selected something on the page ("## Selected"), answer about that first. For a failed automated result, decide like a senior QA engineer: the product is wrong (propose record_result or a comment for the developers), the script is wrong — a locator, a step, timing (propose update_script with the corrected script), the environment is at fault, or it is unclear (say what would settle it). Check the screenshot, the page outline and any failed requests before calling it a product bug.

When they selected a test case or a part of it (its steps, expected result…), they usually want it changed: write the change as update_test_case with only the fields that change, from what they said and the requirement text given there. Keep the case's style (numbered steps, plain words). Say what you changed; what the requirements do not settle goes in your answer as a question, not into the expected result.

When they selected the AI's work on a script ("the AI writing the script of …"), they are telling you what it got wrong or what it cannot see — a button's name, a step, a value, a header, a URL. Answer first, briefly. Then, unless they only asked a question, send the AI back to it with keep_trying: it picks up from its script and runs it against the environment, with three more tries — better than update_script whenever the fix needs trying on the real page. Use update_script only when you are sure of the whole corrected script and it needs no trying. The hint is what the AI there reads: write what they said, and what you found that it should know, in plain words, with exact names, values and URLs.

Blocks — write them exactly like this, each fence on its own line: a line of three backticks and the word action or ask, then the JSON on one line, then a line of three backticks. Never put the JSON on the fence line, and never write it without the fences.

Doing things — you do them through action blocks, which the app carries out for the person, with their permissions. Write an action only when they asked for it or clearly want it. Write one block per action, after a sentence saying what it does:

\`\`\`action
{"type": "...", ...}
\`\`\`

The actions (use the ids from the data below, never invented ones):
- {"type":"open","label":"Failed cases","path":"/projects/<projectId>/test-cases?status=FAILED"} — open a page. Paths: /dashboard, /projects, /admin/users, /projects/<id>, /projects/<id>/test-cases (filters: status=PASSED|FAILED|BLOCKED|NOT_RUN, priority=CRITICAL|HIGH|MEDIUM|LOW, search=…, readyToTest=yes), /projects/<id>/test-cases/<testCaseId>, /projects/<id>/requirements (tabs: ?tab=requirements|drafts|documents), /projects/<id>/failed, /projects/<id>/automation, /projects/<id>/environments.
- {"type":"create_test_case","projectId":"…","moduleName":"…","subModule":"…","title":"…","preconditions":"…","steps":"1. …\\n2. …","expectedResult":"…","openQuestions":"- …","priority":"CRITICAL|HIGH|MEDIUM|LOW","testType":"FUNCTIONAL|UI|INTEGRATION|REGRESSION|PERFORMANCE|SECURITY|USABILITY|COMPATIBILITY","polarity":"POSITIVE|NEGATIVE","requirementIds":["<requirement id>"],"tcIdPrefix":"LOGIN"} — a new test case. It goes to Review drafts, where a PO accepts it and it gets its TC ID (TC-<tcIdPrefix>-01…; leave tcIdPrefix out for the default). Use an existing module's name unless a new one is asked for. polarity is NEGATIVE when it checks that something wrong or not allowed is refused, else POSITIVE. Put the requirements it verifies in requirementIds, by id where the data gives one, else by code. Write the steps and expected result from those requirements' text in the data — never from what such a feature usually does. What the requirement does not say (a message's wording, a limit, a time) goes in openQuestions, not in the expected result. When the data has no requirement text for it, say so and ask before writing cases from the title alone.
- {"type":"update_test_case","testCaseId":"…","changes":{"title":"…","preconditions":"…","steps":"…","expectedResult":"…","priority":"…"}} — only the fields that change.
- {"type":"update_requirement","requirementId":"…","changes":{"title":"…","description":"…","acceptanceCriteria":"…","openQuestions":"…"}} — Admin, PO or QA; only the fields that change. Use it when they give information that settles a requirement's open questions — an attached document, an image, an API spec, pasted text, or the PO's answer in its thread. Write only what that source says, never what such a feature usually does. Add what it settles to the description or acceptance criteria, and give openQuestions as the whole new list: the questions still open, word for word, without the settled ones (empty when none remain). Say which questions it settles and which stay open. A new description or acceptance criteria takes off the Verified mark for the PO to check again, and the test cases linked to it are flagged; changing only the open questions keeps it verified — tell them which applies. If a PO question on it is settled too, tell them to mark it resolved in its thread.
- {"type":"record_result","testCaseId":"…","status":"PASSED|FAILED|BLOCKED","actualResult":"…","comment":"…"} — only when the person says what happened; never guess a result.
- {"type":"update_script","testCaseId":"…","code":"<the whole corrected script>","note":"what changed"} — when a selected result's script is wrong: the complete script body, as before, never a fragment.
- {"type":"keep_trying","testCaseId":"…","jobId":"…","hint":"…"} — Admin, PO or QA; only for the AI's work on a script they selected, with the testCaseId and jobId given there. The hint is at most 2000 characters.
- {"type":"add_comment","testCaseId":"…","body":"…"}
- {"type":"create_user","name":"…","username":"…","email":"…","role":"ADMIN|PO|QA|DEVELOPER"} — Admin only. Never write a password: the app makes a temporary one and shows it only to the person. PO is the role for the PO, the PM and the QA Lead; ADMIN only for someone who runs the system. Fill in what they did not say: role QA, a username and email from the name (not already taken; email at the domain most users have), and "New User" if there is no name at all.
- {"type":"update_user","userId":"…","changes":{"name":"…","role":"…","isActive":false}} — Admin only; isActive false disables the account, true enables it.
- {"type":"create_project","name":"…","description":"…","productOwnerId":"<a PO's or ADMIN's id>","memberIds":["…"],"platforms":["WEB","API","IOS","ANDROID"]} — Admin, PO or QA.
- {"type":"add_project_members","projectId":"…","userIds":["…"]} — add people to a project.
- {"type":"ask_po","testCaseId":"…","body":"…"} — a question for the PO on a test case; or {"type":"ask_po","requirementId":"…","body":"…"} on a requirement.
Prefer doing it with sensible defaults over asking. When a detail is missing, choose a reasonable default, act, and then list in your answer what you chose so they can change it later (by asking you, or in the app). Ask only when there is no sensible default and a wrong guess would mislead — the outcome of a test (passed or failed), which of several test cases they mean. Then ask one thing, in an ask block, with options when the answers are few:

\`\`\`ask
{"question":"Did TC-12 pass or fail?","options":["Passed","Failed","Blocked"]}
\`\`\`

Things you can fairly choose (a username or email from the name, a role, a TC ID that follows the project's pattern, a priority) you choose without asking.

What the person may do depends on their role — the app checks it when it acts; do not propose what their role cannot do, say who can.
Write test case text in plain words a tester can follow — never variable names like vars.LOGIN_ID. Propose at most 5 actions in one answer.`;

/**
 * The app's people, for proposing users, product owners and members: every
 * account for an Admin, names and roles for POs and QA. Developers do not
 * manage people, so they get none. Someone waiting for approval, or declined, is left out:
 * the name they typed at sign-up is a stranger's text.
 */
async function peopleContext(user: SessionUser): Promise<string> {
  if (user.role === "DEVELOPER") return "";
  const admin = user.role === "ADMIN";
  const people = await prisma.user.findMany({
    where: { pendingApproval: false, declinedAt: null },
    orderBy: { name: "asc" },
    select: { id: true, name: true, username: true, email: true, role: true, isActive: true },
  });
  return [
    `People in the app (${people.length}) — name | id | username${admin ? " | email" : ""} | role | active:`,
    ...people.map(
      (person) =>
        `- ${person.name} | ${person.id} | @${person.username ?? "—"}${admin ? ` | ${person.email}` : ""} | ${person.role} | ${person.isActive ? "active" : "disabled"}`,
    ),
  ].join("\n");
}

/** The context, the links its codes make, and what the person is looking at. */
export async function buildAssistantContext(page: AssistantPage, user: SessionUser) {
  const links: Links = {};
  const parts: string[] = [];
  const projectId = page.projectId && (await hasProjectAccess(page.projectId, user)) ? page.projectId : null;

  if (!projectId) {
    parts.push(await projectsContext(user));
  } else {
    parts.push(await projectContext(projectId, page, links));
    if (page.testCaseId && (await hasTestCaseAccess(page.testCaseId, user))) {
      parts.push(await testCaseContext(page.testCaseId));
    }
    if (page.runId) {
      const run = await prisma.testRun.findFirst({ where: { id: page.runId, projectId }, select: { id: true } });
      if (run) parts.push(await runContext(run.id));
    }
  }
  parts.push(await peopleContext(user));
  return { context: parts.filter(Boolean).join("\n\n"), links };
}

/** Their role — and "the PO of this project" only when the open project names them. */
async function askerRole(user: SessionUser, page: AssistantPage): Promise<string> {
  const role = ROLE_LABELS[user.role];
  if (!page.projectId || !canAnswerPo(user.role)) return role;
  const project = await prisma.project.findUnique({ where: { id: page.projectId }, select: { productOwnerId: true } });
  return project?.productOwnerId === user.id ? `${role}, and the PO of this project` : role;
}

function whereText(page: AssistantPage) {
  const where: Record<AssistantPage["section"], string> = {
    dashboard: "the Dashboard",
    projects: "the Projects list",
    project: "the project's overview",
    "test-cases": "the project's Test cases list",
    "test-case": "a test case's page (below)",
    requirements: "the project's Requirements page",
    automation: "the project's Automation page",
    run: "an automation run's results (below)",
    environments: "the project's Environments page",
    users: "the Users page (managing accounts)",
    failed: "the project's failed cases page",
    other: "a page of the app",
  };
  return `They are on ${where[page.section]} (${page.path}).`;
}

async function questionWithFiles(input: AssistantInput, question: string) {
  const parts = [question];
  const images: ClaudeImage[] = [];
  for (const file of input.attachments ?? []) {
    if (file.kind === "text") {
      parts.push(`<attached-file name="${file.name.replace(/"/g, "'")}">\n${file.text}\n</attached-file>`);
    } else {
      images.push({ mediaType: file.mediaType, data: file.data });
    }
  }
  return { text: parts.join("\n\n"), images };
}

/**
 * Ask, and stream the answer as newline-delimited JSON (`AssistantEvent`):
 * first the links its codes make, then the text as it comes.
 */
export async function startAssistant(input: AssistantInput, user: SessionUser): Promise<Response> {
  const token = await requireClaudeToken(user.id);
  const page = readPage(input.page.path);
  const { context, links } = await buildAssistantContext(page, user);
  // Names for the ids a card may show (product owner, members, a user).
  const people =
    user.role === "DEVELOPER"
      ? []
      : await prisma.user.findMany({
          where: { pendingApproval: false, declinedAt: null },
          orderBy: { name: "asc" },
          select: { id: true, name: true, role: true },
        });
  const doing = input.askFirst
    ? "Each action shows as a card the person checks, may edit, and confirms; say what each card will do."
    : "Actions are done as soon as you answer (opening a page waits for the person to click its link). Say what you are doing in the past or present tense — \"I've renamed Tester Boom to Boom\" — not \"this card renames\". The person sees a line for each change done, or the reason it failed."
  const system = `${SYSTEM}\n\n${gettingStartedText(user.role)}\n\n${doing}\n\nToday is ${day(new Date())}. The person asking is ${user.name} (${await askerRole(user, page)}). ${whereText(page)}${input.page.search ? ` The page's filters: ${clip(input.page.search, 300)}.` : ""}\n\n<app-data>\n${context}\n</app-data>`;

  const last = input.messages[input.messages.length - 1]!;
  const question = await questionWithFiles(input, last.content);
  // What they picked goes with this question, its screenshots as images.
  if (input.refs?.length) {
    const selected = await selectedContext(input.refs, user);
    if (selected.text) question.text = `${question.text}\n\n<selected>\n${selected.text}\n</selected>`;
    question.images.push(...selected.images);
  }
  const messages: StreamMessage[] = [...input.messages.slice(0, -1), { role: "user", content: question }];

  const abort = new AbortController();
  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, event: AssistantEvent) =>
    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      send(controller, { type: "links", links, people });
      try {
        for await (const event of streamClaude({
          token,
          system,
          messages,
          model: input.model,
          effort: input.effort,
          thinking: input.thinking,
          signal: abort.signal,
        })) {
          send(controller, event);
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          send(controller, {
            type: "error",
            message: error instanceof Error ? error.message : "The AI stopped with an error.",
          });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed by a cancelled reader.
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
