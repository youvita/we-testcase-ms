import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { buildAssistantContext, readPage, selectedContext } from "./assistant.service";

beforeEach(resetDatabase);

const asSession = (user: { id: string; name: string; email: string; role: string }) =>
  ({ ...user, isActive: true, username: null, image: null }) as SessionUser;

describe("Ask AI's view of the app", () => {
  it("reads where the person is from the path", () => {
    expect(readPage("/projects/p1/test-cases/tc1")).toMatchObject({ projectId: "p1", testCaseId: "tc1", section: "test-case" });
    expect(readPage("/projects/p1/test-cases/trash")).toMatchObject({ projectId: "p1", testCaseId: null, section: "test-cases" });
    expect(readPage("/projects/p1/automation/runs/r1")).toMatchObject({ runId: "r1", section: "run" });
    expect(readPage("/cases/dashboard")).toMatchObject({ projectId: null, section: "dashboard" });
  });

  it("sees the open test case in full, with links for its codes", async () => {
    const { project, module, owner } = await createProject("Billing");
    const tc = await createTestCase(project.id, module.id, "TC-7", "Search a customer");
    await prisma.testCase.update({ where: { id: tc.id }, data: { steps: "1. Type a name", status: "FAILED" } });
    await prisma.testExecution.create({
      data: { testCaseId: tc.id, testerId: owner.id, status: "FAILED", actualResult: "No search field" },
    });

    const { context, links } = await buildAssistantContext(
      readPage(`/projects/${project.id}/test-cases/${tc.id}`),
      asSession(owner),
    );
    expect(context).toContain("## Project: Billing");
    expect(context).toContain(`- Login — ${module.id}`);
    expect(context).toContain("## The test case they have open: TC-7 — Search a customer");
    expect(context).toContain("1. Type a name");
    expect(context).toContain("Actual: No search field");
    expect(links["TC-7"]).toBe(`/projects/${project.id}/test-cases/${tc.id}`);
  });

  it("shows nothing of a project the person cannot open", async () => {
    const { project } = await createProject("Secret");
    const outsider = await createUser("QA");
    const { context } = await buildAssistantContext(readPage(`/projects/${project.id}`), asSession(outsider));
    expect(context).not.toContain("Secret");
    expect(context).not.toContain(project.id);
    expect(context.startsWith("They have no projects yet.")).toBe(true);
  });

  it("gives the AI what was picked on a run: the lines marked, the failure in plain words", async () => {
    const { project, module, owner } = await createProject("Billing");
    const tc = await createTestCase(project.id, module.id, "TC-11", "Delete prompt");
    const run = await prisma.testRun.create({
      data: { projectId: project.id, environmentName: "SIT", createdById: owner.id, status: "FAILED" },
    });
    const item = await prisma.testRunItem.create({
      data: {
        runId: run.id,
        testCaseId: tc.id,
        position: 0,
        status: "FAILED",
        draft: true,
        code: "// Step 1: Search\nawait page.getByRole('searchbox', { name: /search customer/i }).fill('QA');",
        error: "Error: locator.fill: Timeout 15000ms exceeded.\nCall log:\n  - waiting for getByRole('searchbox', { name: /search customer/i })\n\n> 2 | await page...",
      },
    });
    const ref = { kind: "run-item" as const, itemId: item.id, label: "TC-11 · lines 2–2", focus: "script" as const, lines: { from: 2, to: 2 } };

    const { text } = await selectedContext([ref], asSession(owner));
    expect(text).toContain("## Selected: TC-11 · lines 2–2");
    expect(text).toContain("a draft script, never passed yet");
    expect(text).toContain(">   2 | await page.getByRole('searchbox'");
    expect(text).toContain("\n    1 | // Step 1: Search");
    expect(text).toContain("In plain words: Could not fill in the “search customer” search field");

    // Someone who cannot open the project gets nothing of it.
    const outsider = await createUser("QA");
    expect((await selectedContext([ref], asSession(outsider))).text).toBe("");
  });

  it("gives the AI what the AI made of writing a script, and which job keep_trying picks up", async () => {
    const { project, module, owner } = await createProject("Billing");
    const tc = await createTestCase(project.id, module.id, "TC-12", "Get token");
    const run = await prisma.testRun.create({
      data: { projectId: project.id, environmentName: "SIT", createdById: owner.id, status: "FAILED", purpose: "SCRIPT_CHECK" },
    });
    await prisma.testRunItem.create({
      data: {
        runId: run.id,
        testCaseId: tc.id,
        position: 0,
        status: "FAILED",
        draft: true,
        code: "const r = await request.post('/biller-inquiry');\nexpect(r.status()).toBe(200);",
        error: "Error: expect(received).toBe(expected)\n\nExpected: 200\nReceived: 401",
      },
    });
    const result = {
      testCaseId: tc.id,
      outcome: "product_bug",
      code: "const r = await request.post('/biller-inquiry');\nexpect(r.status()).toBe(200);",
      notes: "The gateway rejects the call with 401.",
      attempts: [{ code: "…", runId: run.id, status: "FAILED", error: "Expected: 200\nReceived: 401", change: "Bearer token" }],
    };
    const job = await prisma.aiJob.create({
      data: {
        kind: "WRITE_SCRIPT",
        status: "SUCCEEDED",
        projectId: project.id,
        createdById: owner.id,
        input: { testCaseId: tc.id, instructions: "Use the SIT gateway." },
        result,
      },
    });
    const ref = { kind: "ai-script" as const, jobId: job.id, label: "TC-12 · AI's script, line 2", focus: "script" as const, lines: { from: 2, to: 2 } };

    const { text } = await selectedContext([ref], asSession(owner));
    expect(text).toContain("## Selected: TC-12 · AI's script, line 2 — the AI writing the script of TC-12");
    expect(text).toContain("Outcome: the script works — the product does not meet the expected result.");
    expect(text).toContain("The gateway rejects the call with 401.");
    expect(text).toContain("Use the SIT gateway.");
    expect(text).toContain(">   2 | expect(r.status()).toBe(200);");
    expect(text).toContain("Its last try, as it ran:");
    expect(text).toContain(`keep_trying with testCaseId "${tc.id}" and jobId "${job.id}"`);

    // A job that broke resumes from the last one that finished.
    const broken = await prisma.aiJob.create({
      data: { kind: "WRITE_SCRIPT", status: "FAILED", error: "Runner lost", projectId: project.id, createdById: owner.id, input: { testCaseId: tc.id } },
    });
    const fromBroken = await selectedContext([{ kind: "ai-script", jobId: broken.id, label: "TC-12 · AI's result" }], asSession(owner));
    expect(fromBroken.text).toContain("The job stopped before it finished: Runner lost.");
    expect(fromBroken.text).toContain(`jobId "${job.id}"`);

    const outsider = await createUser("QA");
    expect((await selectedContext([ref], asSession(outsider))).text).toBe("");
  });

  it("gives the AI a picked part of a test case, as stored, with the requirements to write changes from", async () => {
    const { project, module, owner } = await createProject("Billing");
    const tc = await createTestCase(project.id, module.id, "TC-13", "Token is accepted");
    await prisma.testCase.update({
      where: { id: tc.id },
      data: { steps: "1. POST /oauth2/token\n2. Call vars.API_URL with the token", expectedResult: "HTTP 200, code 000" },
    });
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, title: "API spec", content: "…", charCount: 1, createdById: owner.id },
    });
    const requirement = await prisma.requirement.create({
      data: { projectId: project.id, docId: doc.id, code: "API-01", title: "Get token", acceptanceCriteria: "Returns expires_in 3600" },
    });
    await prisma.testCaseRequirement.create({ data: { testCaseId: tc.id, requirementId: requirement.id } });
    const ref = { kind: "test-case" as const, testCaseId: tc.id, label: "TC-13 · steps", field: "steps" as const };

    const { text } = await selectedContext([ref], asSession(owner));
    expect(text).toContain("## Selected: TC-13 · steps — test case TC-13");
    expect(text).toContain(`update_test_case with testCaseId "${tc.id}"`);
    expect(text).toContain("Steps (picked), as stored:\n    1. POST /oauth2/token\n    2. Call vars.API_URL");
    // Only the picked part, not the others.
    expect(text).not.toContain("Expected result, as stored");
    expect(text).toContain("[API-01]");
    expect(text).toContain("Acceptance criteria: Returns expires_in 3600");

    const whole = await selectedContext([{ kind: "test-case", testCaseId: tc.id, label: "TC-13 · test case" }], asSession(owner));
    expect(whole.text).toContain("Expected result, as stored:\n    HTTP 200, code 000");

    const outsider = await createUser("QA");
    expect((await selectedContext([ref], asSession(outsider))).text).toBe("");
  });

  it("knows the app's people as far as the person's role may see them", async () => {
    const admin = await createUser("ADMIN");
    const qa = await createUser("QA");
    const developer = await createUser("DEVELOPER");
    const page = readPage("/admin/users");
    expect(page.section).toBe("users");

    const forAdmin = (await buildAssistantContext(page, asSession(admin))).context;
    expect(forAdmin).toContain(`${qa.name} | ${qa.id}`);
    expect(forAdmin).toContain(qa.email);
    expect(forAdmin).toContain(`| ADMIN | active`);

    const forQa = (await buildAssistantContext(page, asSession(qa))).context;
    expect(forQa).toContain(`${admin.name} | ${admin.id}`);
    expect(forQa).not.toContain(admin.email);

    expect((await buildAssistantContext(page, asSession(developer))).context).not.toContain("People in the app");
  });
});

