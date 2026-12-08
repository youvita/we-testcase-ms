import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { deleteTestRuns, getLastFinishedRun, listTestRunsPage, queueRun, recordDraftFailure, reportItemResult } from "./test-run.service";

beforeEach(resetDatabase);

async function runs(count: number) {
  const { project, owner } = await createProject();
  for (let number = 1; number <= count; number += 1) {
    await prisma.testRun.create({
      data: {
        projectId: project.id,
        number,
        environmentName: "UAT",
        createdById: owner.id,
        status: "PASSED",
        finishedAt: new Date(),
      },
    });
  }
  return { project, owner };
}

describe("listTestRunsPage", () => {
  it("pages the project's runs, newest first", async () => {
    const { project } = await runs(12);

    const first = await listTestRunsPage(project.id, { page: 1, pageSize: 5 });
    const last = await listTestRunsPage(project.id, { page: 3, pageSize: 5 });

    expect(first).toMatchObject({ page: 1, total: 12, totalPages: 3 });
    expect(first.items.map((run) => run.number)).toEqual([12, 11, 10, 9, 8]);
    expect(last.items.map((run) => run.number)).toEqual([2, 1]);
  });

  it("shows the last page for a page past the end, and leaves script checks out", async () => {
    const { project, owner } = await runs(3);
    await prisma.testRun.create({
      data: { projectId: project.id, purpose: "SCRIPT_CHECK", environmentName: "UAT", createdById: owner.id },
    });

    const page = await listTestRunsPage(project.id, { page: 9, pageSize: 2 });

    expect(page).toMatchObject({ page: 2, total: 3, totalPages: 2 });
    expect(page.items.map((run) => run.number)).toEqual([1]);
  });
});

describe("getLastFinishedRun", () => {
  it("is the newest finished run that was not cancelled", async () => {
    const { project, owner } = await runs(2);
    await prisma.testRun.createMany({
      data: [
        { projectId: project.id, number: 3, environmentName: "UAT", createdById: owner.id, status: "CANCELLED", finishedAt: new Date() },
        { projectId: project.id, number: 4, environmentName: "UAT", createdById: owner.id, status: "RUNNING" },
      ],
    });

    expect((await getLastFinishedRun(project.id))?.number).toBe(2);
  });
});

describe("a failed automated case in its history", () => {
  const code = [
    'await page.goto("/login");',
    'await page.getByRole("button", { name: "Log in" }).click();',
    "await expect(page).not.toHaveURL(/login/);",
    "",
    "// Step 1: Save the customer",
    'await page.getByRole("button", { name: "Save" }).click();',
    "await expect(page.getByText('Saved')).toBeVisible();",
  ].join("\n");

  async function runOne() {
    const { project, module, owner } = await createProject();
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    const run = await prisma.testRun.create({
      data: { projectId: project.id, number: 7, environmentName: "UAT", createdById: owner.id, status: "RUNNING" },
    });
    const item = await prisma.testRunItem.create({
      data: { runId: run.id, testCaseId: testCase.id, position: 0, code },
    });
    return { testCase, item };
  }
  const latest = (testCaseId: string) =>
    prisma.testExecution.findFirstOrThrow({ where: { testCaseId }, orderBy: { executedAt: "desc" } });

  it("is blocked, in plain words, when it fails before its first step", async () => {
    const { testCase, item } = await runOne();
    await reportItemResult(
      item.id,
      {
        status: "FAILED",
        error: [
          "Error: expect(page).not.toHaveURL(expected) failed",
          "",
          "Expected pattern: not /login/",
          'Received string: "https://uat.example.com/login"',
          "Timeout: 5000ms",
          "",
          "> 3 | await expect(page).not.toHaveURL(/login/);",
          "    at script:3:24",
        ].join("\n"),
      },
      [],
    );

    const execution = await latest(testCase.id);
    expect(execution.status).toBe("BLOCKED");
    expect(execution.actualResult).toBe(
      "Could not sign in: after clicking the “Log in” button, the page stayed on https://uat.example.com/login.",
    );
    // The run keeps the whole error.
    expect((await prisma.testRunItem.findUniqueOrThrow({ where: { id: item.id } })).error).toContain("Expected pattern");
  });

  it("is failed, at its step, when a step fails", async () => {
    const { testCase, item } = await runOne();
    await reportItemResult(
      item.id,
      {
        status: "FAILED",
        error:
          "Error: expect(locator).toBeVisible() failed\n\nLocator: getByText('Saved')\nExpected: visible\nTimeout: 5000ms\n\n> 7 | await expect(page.getByText('Saved')).toBeVisible();",
      },
      [],
    );

    const execution = await latest(testCase.id);
    expect(execution.status).toBe("FAILED");
    expect(execution.actualResult).toMatch(/^At step 1 \(Save the customer\): the text “Saved” did not appear within 5 s\./);
  });
});

describe("an automated API case in its history", () => {
  let uploads: string;
  beforeAll(async () => {
    uploads = await mkdtemp(path.join(os.tmpdir(), "wtc-api-result-"));
    process.env.UPLOAD_DIR = uploads;
  });
  afterAll(async () => {
    await rm(uploads, { recursive: true, force: true });
    delete process.env.UPLOAD_DIR;
  });

  const calls = [
    {
      method: "POST",
      url: "https://api.example.com/uat/oauth2/token",
      status: 200,
      statusText: "OK",
      durationMs: 90,
      requestBody: "grant_type=client_credentials",
      responseType: "application/json",
      responseBody: '{\n  "access_token": "eyJ.real.token",\n  "expires_in": 3600\n}',
    },
    {
      method: "POST",
      url: "https://api.example.com/uat/qr-service/generate-qr/static",
      status: 200,
      statusText: "OK",
      durationMs: 210,
      requestBody: '{\n  "billRefId": "KBPB0002"\n}',
      responseType: "application/json",
      responseBody: '{\n  "code": "000"\n}',
    },
  ];

  async function runOne(platform: "API" | "WEB") {
    const { project, module, owner } = await createProject();
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    await prisma.testCase.update({ where: { id: testCase.id }, data: { platform } });
    const run = await prisma.testRun.create({
      data: { projectId: project.id, number: 3, environmentName: "UAT", createdById: owner.id, status: "RUNNING" },
    });
    const item = await prisma.testRunItem.create({
      data: { runId: run.id, testCaseId: testCase.id, position: 0, code: "await request.post('/oauth2/token');" },
    });
    await reportItemResult(item.id, { status: "PASSED" }, [
      { kind: "requests", name: "api-calls.json", bytes: Buffer.from(JSON.stringify(calls)) },
    ]);
    return prisma.testExecution.findFirstOrThrow({ where: { testCaseId: testCase.id } });
  }

  it("records a pass with its requests and responses, tokens hidden", async () => {
    const execution = await runOne("API");
    expect(execution.status).toBe("PASSED");
    expect(execution.actualResult).toContain("1. POST /uat/oauth2/token → 200 OK\nRequest:\ngrant_type=client_credentials");
    expect(execution.actualResult).toContain('2. POST /uat/qr-service/generate-qr/static → 200 OK\nRequest:\n{\n  "billRefId": "KBPB0002"\n}');
    expect(execution.actualResult).toContain('"access_token": "••••••"');
    expect(execution.actualResult).not.toContain("eyJ.real.token");
  });

  it("leaves a Web case's pass as it was", async () => {
    expect((await runOne("WEB")).actualResult).toBeNull();
  });
});

describe("a draft script that caught a real bug", () => {
  const code = 'await page.goto("/");\n\n// Step 1: Check the message\nawait expect(page.getByRole("alert")).toContainText("Not approved");';
  const error = 'Error: expect(locator).toContainText(expected) failed\n\n> 4 | await expect(page.getByRole("alert")).toContainText("Not approved");\n    at script:4:40';

  async function failedDraft() {
    const { project, module, owner } = await createProject();
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    await prisma.automationScript.create({ data: { testCaseId: testCase.id, code, updatedById: owner.id } });
    const run = await prisma.testRun.create({
      data: { projectId: project.id, number: 3, environmentName: "SIT", createdById: owner.id, status: "RUNNING" },
    });
    const item = await prisma.testRunItem.create({
      data: { runId: run.id, testCaseId: testCase.id, position: 0, code, draft: true },
    });
    await reportItemResult(item.id, { status: "FAILED", error }, []);
    return { testCase, item, owner };
  }

  it("is not recorded on its own, and is once QA says the script is right", async () => {
    const { testCase, item, owner } = await failedDraft();
    expect(await prisma.testExecution.count({ where: { testCaseId: testCase.id } })).toBe(0);

    await recordDraftFailure(item.id, { id: owner.id, name: "Quinn" });
    const execution = await prisma.testExecution.findFirstOrThrow({ where: { testCaseId: testCase.id } });
    expect(execution.status).toBe("FAILED");
    expect(execution.comment).toContain("script confirmed by Quinn");
    expect((await prisma.testRunItem.findUniqueOrThrow({ where: { id: item.id } })).executionId).toBe(execution.id);
    // The script is trusted from now on.
    expect((await prisma.automationScript.findUniqueOrThrow({ where: { testCaseId: testCase.id } })).verifiedAt).not.toBeNull();

    // Once only.
    await expect(recordDraftFailure(item.id, { id: owner.id, name: "Quinn" })).rejects.toThrow(/already recorded/);
  });
});

describe("deleting runs", () => {
  async function passedRun() {
    const { project, module, owner } = await createProject();
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    const env = await prisma.runEnvironment.create({ data: { projectId: project.id, name: "SIT", webBaseUrl: "https://sit.example.test" } });
    const run = await queueRun({
      projectId: project.id,
      userId: owner.id,
      environment: { id: env.id, name: "SIT" },
      purpose: "RUN",
      recordResults: true,
      items: [{ testCaseId: testCase.id, code: "await page.goto('/');" }],
    });
    await prisma.testRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });
    const item = await prisma.testRunItem.findFirstOrThrow({ where: { runId: run.id } });
    await reportItemResult(item.id, { status: "PASSED" }, []);
    await prisma.testRun.update({ where: { id: run.id }, data: { status: "PASSED" } });
    return { project, testCase, owner, env, run };
  }
  const asQa = (user: { id: string }) => ({ id: user.id, role: "QA" as const });

  it("keeps the results on the case unless asked, and never reuses the number", async () => {
    const { project, testCase, owner, env, run } = await passedRun();
    expect(run.number).toBe(1);
    expect(run.code).toMatch(/^[2-9A-HJKMNP-Z]{5}$/);
    await deleteTestRuns(project.id, [run.id], asQa(owner), false);
    expect(await prisma.testRun.count()).toBe(0);
    expect(await prisma.testExecution.count({ where: { testCaseId: testCase.id } })).toBe(1);

    const next = await queueRun({
      projectId: project.id,
      userId: owner.id,
      environment: { id: env.id, name: "SIT" },
      purpose: "RUN",
      recordResults: true,
      items: [{ testCaseId: testCase.id, code: "x" }],
    });
    expect(next.number).toBe(2);
  });

  it("takes the results with it when asked", async () => {
    const { project, testCase, owner, run } = await passedRun();
    const result = await deleteTestRuns(project.id, [run.id], asQa(owner), true);
    expect(result).toEqual({ deleted: 1, resultsDeleted: 1, resultsKept: 0 });
    expect(await prisma.testExecution.count({ where: { testCaseId: testCase.id } })).toBe(0);
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: testCase.id } })).status).toBe("NOT_RUN");
  });

  it("is for whoever started it, or an admin, and not while it runs", async () => {
    const { project, owner, run } = await passedRun();
    const other = await createUser("QA");
    await expect(deleteTestRuns(project.id, [run.id], asQa(other), false)).rejects.toThrow(/started by someone else/);
    await prisma.testRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });
    await expect(deleteTestRuns(project.id, [run.id], asQa(owner), false)).rejects.toThrow(/still going/);
    await prisma.testRun.update({ where: { id: run.id }, data: { status: "PASSED" } });
    await deleteTestRuns(project.id, [run.id], { id: other.id, role: "ADMIN" }, false);
  });
});

describe("a result the runner reports", () => {
  async function runningItem() {
    const { project, module, owner } = await createProject();
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    const env = await prisma.runEnvironment.create({ data: { projectId: project.id, name: "UAT", webBaseUrl: "https://uat.example.test" } });
    const run = await queueRun({
      projectId: project.id,
      userId: owner.id,
      environment: { id: env.id, name: "UAT" },
      purpose: "RUN",
      recordResults: true,
      items: [{ testCaseId: testCase.id, code: "await page.goto('/');" }],
    });
    await prisma.testRun.update({ where: { id: run.id }, data: { status: "RUNNING" } });
    const item = await prisma.testRunItem.findFirstOrThrow({ where: { runId: run.id } });
    return { testCase, item };
  }

  it("is stored even when the script printed bytes Postgres cannot keep", async () => {
    const { testCase, item } = await runningItem();
    // A PNG decoded to text, as a script checking a QR image may print it,
    // and an emoji cut in half by the log's length limit.
    const log = "\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR" + "x".repeat(19_999) + "😀";
    await reportItemResult(item.id, { status: "PASSED", log, error: "a\u0000b" }, []);

    const stored = await prisma.testRunItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(stored.status).toBe("PASSED");
    expect(stored.executionId).not.toBeNull();
    expect(stored.log).not.toContain("\u0000");
    expect(stored.error).toBe("ab");
    expect(await prisma.testExecution.count({ where: { testCaseId: testCase.id } })).toBe(1);
  });

  it("records nothing on the case when the item can no longer take it", async () => {
    const { testCase, item } = await runningItem();
    // The runner gave up and finished the run meanwhile: the item is skipped.
    await prisma.testRunItem.update({ where: { id: item.id }, data: { status: "SKIPPED" } });
    await expect(reportItemResult(item.id, { status: "PASSED" }, [])).rejects.toThrow(/already has a result/);
    expect(await prisma.testExecution.count({ where: { testCaseId: testCase.id } })).toBe(0);
  });
});
