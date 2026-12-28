import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { badRequest, HttpError, notFound } from "@/lib/api";
import { AiError, askClaude, parseJsonReply, type ClaudeImage } from "@/lib/claude";
import { isAutomationConfigured } from "@/lib/runner-auth";
import type { SessionUser } from "@/lib/session";
import {
  PRIORITIES,
  TEST_TYPES,
  WEB_SITE_LABELS,
  baseUrlKind,
  environmentBaseUrl,
  type WebSite,
  type AiJobDto,
  type AiModel,
  type ExploreAppResult,
  type GenerationDepth,
} from "@wetestcase/dto";

import { defineJob, enqueueJob } from "./ai-job.service";
import {
  draftReplySchema,
  moduleOutline,
  parseItems,
  POLARITY_RULE,
  SUB_MODULE_RULE,
} from "./ai-requirements.service";
import { cleanGenerated } from "./clean-case-text.service";
import { getEnvironmentOutline } from "./run-environment.service";
import { queueRun, readItemPages, waitForRun } from "./test-run.service";

/**
 * Suggest test cases by looking at the application itself — black-box, no
 * document needed.
 *
 * The runner opens each page in a real browser (after an optional sign-in,
 * borrowed from an automated case's script) and captures its outline and a
 * screenshot, as a script check that records nothing. Claude studies the
 * pages next to the project's existing cases and suggests what is missing.
 * The suggestions are drafts: QA accepts them in Review drafts.
 */

const MAX_PAGES = 5;
const OUTLINE_CHARS = 20_000;

/**
 * The script the runner executes: sign in (if asked), then visit each page
 * and attach its outline and screenshot under the names the runner uploads.
 * `test` is the spec's own, so `test.info()` reaches this test's attachments.
 */
export function explorationScript(paths: string[], setupCode: string | null) {
  const visits = paths.map((p) => `await visit(${JSON.stringify(p)});`).join("\n");
  return `${setupCode ? `// Sign in first, with the chosen case's own script\n${setupCode}\n\n` : ""}// Look at each page: its outline (fields, buttons, text) and a screenshot
const visit = async (path) => {
  await page.goto(path);
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
  // Let the page settle: loading placeholders give way to its data. Read it
  // each second until it has not changed for two seconds and no longer says
  // it is loading — for up to about ten seconds.
  const read = () => page.locator("body").ariaSnapshot({ timeout: 10000 });
  const loading = (text) => /\\bloading\\b|please wait/i.test(text);
  let outline = await read();
  let unchanged = 0;
  for (let i = 0; i < 10 && (unchanged < 2 || loading(outline)); i += 1) {
    await page.waitForTimeout(1000);
    const again = await read();
    unchanged = again === outline ? unchanged + 1 : 0;
    outline = again;
  }
  // Sent somewhere else — a sign-in page, most often: say so.
  // Paths join onto the site's base URL as the runner joins them.
  const trim = (pathname) => pathname.replace(/\\/+$/, "") || "/";
  const asked = trim(new URL(join(siteUrl, path), page.url()).pathname);
  const landed = trim(new URL(page.url()).pathname);
  const moved = asked !== landed ? "Asked for " + asked + ", but the browser ended on " + landed + ".\\n" : "";
  await test.info().attach("page-snapshot", {
    body: "URL: " + page.url() + "\\nTitle: " + (await page.title()) + "\\n\\n" + moved + outline.slice(0, 60000),
    contentType: "text/plain",
  });
  await test.info().attach("screenshot", { body: await page.screenshot(), contentType: "image/png" });
};
${visits}`;
}

const EXPLORE_SYSTEM = `You are a senior QA analyst doing black-box test design on a live web application. You see the pages themselves — their outline (every field, button, link and text, from Playwright's aria snapshot) and screenshots — not source code or specifications.

Suggest the test cases a careful tester would write for what is on these pages:
- the main positive flows,
- negative and validation cases: empty, too long, wrong format, wrong credentials,
- boundaries the fields imply,
- states and messages the page shows or should show,
- links and navigation that must work.

Rules:
- Base every case on something actually visible. Never invent features the pages do not show.
- The list of existing cases is there only so you do not repeat them. Never take features, fields, API details or ideas from it.
- If a page shows only loading placeholders, a sign-in form instead of the page asked for, an error, or almost nothing, suggest no cases for it. Say what you saw in observations instead — e.g. "/qr-collections showed only loading placeholders; sign in first or let it load".
- When an expected result depends on behaviour you cannot see (an exact error message, a rule), describe what to check, and put what the PO has to settle in openQuestions — one per line starting "- ". Never write "(confirm with PO)" in the other fields.
- Do not repeat cases the project already has.
- Never use real data. Write test accounts and other test data in plain words a person can follow — "the test login ID and password" — never as variable names or code such as vars.LOGIN_ID. Scripts get the variables separately.
- Write in English, whatever language the application is in.
- ${SUB_MODULE_RULE}

testType is one of ${TEST_TYPES.join(", ")}; priority is one of ${PRIORITIES.join(", ")}.
${POLARITY_RULE}

Answer with JSON only, in exactly this shape:
{"testCases":[{"module":"","subModule":"","title":"","preconditions":"","steps":[""],"expectedResult":"","openQuestions":"","testType":"FUNCTIONAL","polarity":"POSITIVE","priority":"MEDIUM"}],"observations":[""]}
"observations" are short notes on things a tester should know that are not test cases — e.g. a field without a label, a broken-looking element, text that seems wrong. Leave it empty if there is nothing.`;

/** "Customers › Create", or the module alone. */
function groupName(module: string, subModule: string | null) {
  return subModule ? `${module} › ${subModule}` : module;
}

const DEPTH_GUIDE: Record<GenerationDepth, string> = {
  essential: "About 4–8 cases per page: the main flows and the most important negative cases.",
  thorough: "As many cases as the page warrants: every field's validation, boundaries, states and navigation.",
};

const observationsSchema = z.array(z.string().trim().min(1)).catch([]);

type ExplorationInput = {
  environmentId: string;
  paths: string[];
  setupTestCaseId?: string;
  /** The site the pages are on; Web for jobs queued before there was a choice. */
  site?: WebSite;
  depth: GenerationDepth;
  instructions?: string;
  /** The AI model to use; the server's default when absent. */
  model?: AiModel;
};

/**
 * What exploring works from — the project, environment and sign-in script —
 * checked when it is asked for and again when the job is built.
 */
async function loadExploration(projectId: string, input: ExplorationInput) {
  if (!isAutomationConfigured()) {
    throw new HttpError(503, "Automation is not set up on this server (RUNNER_TOKEN), so the app cannot be opened.");
  }
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true, platforms: true },
  });
  if (!project) throw notFound("Project");
  if (!project.platforms.includes("WEB")) {
    throw badRequest("Exploring opens web pages; add Web to this project's platforms first.");
  }

  const site: WebSite = input.site ?? "WEB";
  const kind = baseUrlKind({ platform: "WEB", site });
  const env = await getEnvironmentOutline(input.environmentId, projectId);
  const baseUrl = environmentBaseUrl(env, kind);
  if (!baseUrl) throw badRequest(`${env.name} has no ${kind} base URL. Add it in Environments.`);

  let setup: { tcId: string; code: string } | null = null;
  if (input.setupTestCaseId) {
    const found = await prisma.testCase.findFirst({
      where: { id: input.setupTestCaseId, projectId, platform: "WEB" },
      select: { id: true, tcId: true, site: true, script: { select: { code: true } } },
    });
    if (!found?.script) throw badRequest("The sign-in case needs a Web automation script.");
    // Its script's paths open on its own site; signing in to one site does
    // not sign in to the other.
    if (found.site !== site) {
      throw badRequest(`${found.tcId} signs in to the ${WEB_SITE_LABELS[found.site]} site, not ${WEB_SITE_LABELS[site]}.`);
    }
    setup = { tcId: found.tcId, code: found.script.code };
  }

  return { project, env, site, baseUrl, setup, paths: input.paths.slice(0, MAX_PAGES) };
}

export async function startExploration(
  projectId: string,
  user: SessionUser,
  input: ExplorationInput,
): Promise<AiJobDto> {
  const { paths } = await loadExploration(projectId, input);
  return enqueueJob({
    projectId,
    kind: "EXPLORE_APP",
    userId: user.id,
    input: { ...input, paths },
  });
}

defineJob("EXPLORE_APP", async (job) => {
  const input = job.input as ExplorationInput;
  const projectId = job.projectId;
  const { project, env, site, baseUrl, setup, paths } = await loadExploration(projectId, input);
  return async ({ jobId, token, progress, setResult, throwIfCancelled, signal }) => {
    await progress(0, 2);
    const result: ExploreAppResult = { pages: [], drafted: 0, observations: [], runId: null };

    // 1. Look at the pages.
    const queued = await queueRun({
      projectId,
      userId: job.createdById,
      environment: env,
      purpose: "SCRIPT_CHECK",
      recordResults: false,
      // No test case: exploring comes before there are any.
      items: [{ testCaseId: null, site, code: explorationScript(paths, setup?.code ?? null) }],
    });
    result.runId = queued.id;
    await setResult(result);

    const run = await waitForRun(queued.id);
    const item = run.items[0];
    // Only a visit that got through every page counts: when one fails, the
    // last outline the runner took is of whatever error page was left.
    const pages =
      item?.status === "PASSED" ? await readItemPages(item.id, paths.length) : [];
    if (pages.length === 0) {
      const reason = item?.error?.split("\n")[0] ?? run.error ?? "the pages did not load";
      throw new AiError(
        setup
          ? `Could not sign in with ${setup.tcId} or open the pages: ${reason}`
          : `Could not open the pages on ${env.name}: ${reason}`,
      );
    }
    result.pages = pages.map((p) => ({ url: p.url, title: p.title }));
    await setResult(result);
    await progress(1, 2);

    // 2. Ask Claude what to test.
    const [modules, current, pending] = await Promise.all([
      moduleOutline(projectId),
      // Web cases only: exploring suggests Web tests, and an API case's
      // details are not something these pages show.
      prisma.testCase.findMany({
        where: { projectId, platform: "WEB", site },
        orderBy: { tcId: "asc" },
        take: 300,
        select: { title: true, subModule: true, module: { select: { name: true } } },
      }),
      // Suggestions still waiting for review count too — exploring the same
      // page twice before reviewing must not suggest everything again.
      prisma.testCaseDraft.findMany({
        where: { projectId, status: "PENDING", platform: "WEB", site },
        take: 200,
        select: { title: true, moduleName: true, subModule: true },
      }),
    ]);
    const existing = [
      ...current.map((c) => `- [${groupName(c.module.name, c.subModule)}] ${c.title}`),
      ...pending.map(
        (d) => `- [${groupName(d.moduleName, d.subModule)}] ${d.title} (suggested, awaiting review)`,
      ),
    ];

    const images: ClaudeImage[] = pages.flatMap((p) => (p.screenshot ? [p.screenshot] : []));
    const prompt = `Project: ${project.name}
Environment: ${env.name}, ${WEB_SITE_LABELS[site]} site (${baseUrl})
${setup ? `Signed in first, using the script of ${setup.tcId}.\n` : ""}Test data the environment provides (describe it in words in the steps): ${env.variables.map((v) => v.key).join(", ") || "none"}
Existing modules (reuse a name when one fits): ${modules}
How many cases: ${DEPTH_GUIDE[input.depth]}
${input.instructions ? `Instructions from QA: ${input.instructions}\n` : ""}
Test cases the project already has or has been suggested (do not repeat these):
${existing.length ? existing.join("\n") : "(none)"}

The pages, in the order visited — screenshots are attached in the same order:

${pages
.map(
  (p, index) => `### Page ${index + 1}: ${p.title || "(no title)"} — ${p.url}
\`\`\`yaml
${p.outline.replace(/^URL: .*\nTitle: .*\n\n/, "").slice(0, OUTLINE_CHARS)}
\`\`\``,
)
.join("\n\n")}`;

    const reply = await askClaude({
      token,
      signal,
      model: input.model,
      system: EXPLORE_SYSTEM,
      images,
      prompt,
    });
    const cases = parseItems(reply, "testCases", draftReplySchema).map(cleanGenerated);
    const json = parseJsonReply(reply) as { observations?: unknown };
    result.observations = observationsSchema.parse(json.observations);

    throwIfCancelled();
    await prisma.testCaseDraft.createMany({
      data: cases.map((c) => ({
        projectId,
        jobId,
        moduleName: c.module,
        subModule: c.subModule,
        title: c.title,
        preconditions: c.preconditions ?? null,
        steps: c.steps ?? null,
        expectedResult: c.expectedResult ?? null,
        openQuestions: c.openQuestions ?? null,
        testType: c.testType,
        polarity: c.polarity,
        priority: c.priority,
        platform: "WEB" as const,
        site,
        requirementIds: [],
        origin: "EXPLORE" as const,
      })),
    });
    result.drafted = cases.length;
    await setResult(result);
    await progress(2, 2);

    if (cases.length === 0) {
      throw new AiError("The AI did not suggest any new test cases for these pages.");
    }
    return `Suggested ${cases.length} test case${cases.length === 1 ? "" : "s"} from ${pages.length} page${pages.length === 1 ? "" : "s"} — review them before they are added`;
  };
});
