import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { toRole } from "@/lib/constants";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, resetDatabase } from "@/test/db";
import type { ScriptWritingResult } from "@wetestcase/dto";

import { getJob } from "./ai-job.service";
import { savedValueNames, startScriptWriting } from "./ai-scripts.service";

vi.mock("./claude-connection.service", () => ({
  requireClaudeToken: async () => "test-token",
}));
vi.mock("@/lib/runner-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/runner-auth")>()),
  isAutomationConfigured: () => true,
}));

const SCRIPT = `const res = await request.post("/qr/status", { data: { qrId: vars.qrId } });\nexpect(res.status()).toBe(200);`;

/** Every prompt sent; the reply is a script that will pass. */
const prompts: string[] = [];
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    return ["```ts", SCRIPT, "```", "```json", JSON.stringify({ verdict: "draft", change: "First version", notes: "" }), "```"].join("\n");
  },
}));

/** No runner here: every queued check passes at once. */
vi.mock("./test-run.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./test-run.service")>();
  return {
    ...actual,
    waitForRun: async (runId: string) => {
      await prisma.testRunItem.updateMany({ where: { runId }, data: { status: "PASSED", durationMs: 100 } });
      await prisma.testRun.update({ where: { id: runId }, data: { status: "PASSED" } });
      return actual.getTestRun(runId);
    },
  };
});

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
});

async function setUp() {
  const { project, module, owner } = await createProject();
  const environment = await prisma.runEnvironment.create({
    data: { projectId: project.id, name: "SIT", apiBaseUrl: "https://sit.example.test/api" },
  });
  const api = (tcId: string, title: string) =>
    createTestCase(project.id, module.id, tcId, title).then((tc) =>
      prisma.testCase.update({ where: { id: tc.id }, data: { platform: "API" } }),
    );
  const token = await api("TC-1", "Get token");
  const generate = await api("TC-2", "Generate QR");
  const status = await api("TC-3", "Check QR status");
  await prisma.automationScript.create({
    data: {
      testCaseId: token.id,
      updatedById: owner.id,
      code: `const body = await (await request.post("/auth/token")).json();\nsave("accessToken", body.data.access_token, { secret: true });`,
    },
  });
  // TC-2 has no script yet.
  const scenario = await prisma.scenario.create({
    data: {
      projectId: project.id,
      name: "QR payment",
      cases: {
        create: [token, generate, status].map((tc, position) => ({ testCaseId: tc.id, position })),
      },
    },
  });
  const user = { id: owner.id, name: owner.name, email: owner.email, role: toRole(owner.role) } as SessionUser;
  return { project, environment, token, generate, status, scenario, user };
}

async function finished(jobId: string) {
  await vi.waitFor(
    async () => {
      const job = await getJob(jobId);
      expect(["SUCCEEDED", "FAILED"]).toContain(job.status);
    },
    { timeout: 5000 },
  );
  return getJob(jobId);
}

describe("writing a script for a later step of a scenario", () => {
  it("runs the steps before it first, and tells the AI what they save", async () => {
    const { environment, token, status, scenario, user } = await setUp();

    const job = await finished(
      (await startScriptWriting(status.id, user, { environmentId: environment.id, scenarioId: scenario.id })).id,
    );

    expect(job.status).toBe("SUCCEEDED");
    const result = job.result as ScriptWritingResult;
    expect(result.outcome).toBe("passed");
    expect(result.scenario).toMatchObject({ name: "QR payment", step: 3, total: 3 });
    expect(result.scenario!.before.map((s) => [s.tcId, s.hasScript])).toEqual([
      ["TC-1", true],
      ["TC-2", false],
    ]);

    // The try ran TC-1 (TC-2 has no script) and then this case, in order.
    const run = await prisma.testRun.findUniqueOrThrow({
      where: { id: result.attempts[0]!.runId },
      include: { items: { orderBy: { position: "asc" } } },
    });
    expect(run.inOrder).toBe(true);
    expect(run.items.map((i) => i.testCaseId)).toEqual([token.id, status.id]);
    expect(run.items[1]!.code).toBe(SCRIPT);

    expect(prompts[0]).toContain('step 3 of 3 in the scenario "QR payment"');
    expect(prompts[0]).toContain("- vars.accessToken (secret) — saved by TC-1");
    expect(prompts[0]).toContain("TC-2: Generate QR (API) — HAS NO SCRIPT YET");
  });

  it("tries the case on its own without a scenario", async () => {
    const { environment, status, user } = await setUp();

    const job = await finished((await startScriptWriting(status.id, user, { environmentId: environment.id })).id);

    const result = job.result as ScriptWritingResult;
    expect(result.scenario).toBeUndefined();
    const run = await prisma.testRun.findUniqueOrThrow({
      where: { id: result.attempts[0]!.runId },
      include: { items: true },
    });
    expect(run.items.map((i) => i.testCaseId)).toEqual([status.id]);
    expect(prompts[0]).not.toContain("in the scenario");
  });

  it("refuses a scenario the case is not in", async () => {
    const { project, environment, status, user } = await setUp();
    const other = await prisma.scenario.create({ data: { projectId: project.id, name: "Smoke test" } });

    await expect(
      startScriptWriting(status.id, user, { environmentId: environment.id, scenarioId: other.id }),
    ).rejects.toThrow("not in Smoke test");
  });
});

describe("the values a script saves", () => {
  it("finds each save() name and whether it is secret", () => {
    expect(
      savedValueNames(`save("qrId", body.data.qrId);\nsave('accessToken', t, { secret: true });\nsave(\`billNo\`, b);`),
    ).toEqual([
      { name: "qrId", secret: false },
      { name: "accessToken", secret: true },
      { name: "billNo", secret: false },
    ]);
  });
});
