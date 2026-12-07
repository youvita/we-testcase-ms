import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { listProjects } from "./project.service";
import {
  createScenario,
  deleteScenario,
  listScenarios,
  runScenario,
  updateScenario,
} from "./scenario.service";

beforeEach(resetDatabase);

/** A project with an environment and automated Web cases A, B and C. */
async function setUp() {
  const { project, module, owner } = await createProject();
  const environment = await prisma.runEnvironment.create({
    data: { projectId: project.id, name: "UAT", webBaseUrl: "https://uat.example.com" },
  });
  const [a, b, c] = await Promise.all(
    ["TC-A", "TC-B", "TC-C"].map((tcId) => createTestCase(project.id, module.id, tcId)),
  );
  for (const testCase of [a!, b!, c!]) {
    await prisma.automationScript.create({
      data: { testCaseId: testCase.id, code: `// ${testCase.tcId}`, updatedById: owner.id },
    });
  }
  return { project, module, owner, environment, a: a!, b: b!, c: c! };
}

/** A scenario of these cases, in this order. */
async function scenarioOf(projectId: string, testCaseIds: string[], signInTestCaseId: string | null = null, name = "Smoke test") {
  const created = await createScenario(projectId, { name });
  return updateScenario(created.id, { testCaseIds, signInTestCaseId });
}

describe("updateScenario", () => {
  it("keeps the cases in the order given, and replaces the old list", async () => {
    const { project, a, b, c } = await setUp();

    const scenario = await scenarioOf(project.id, [a.id, b.id]);
    const saved = await updateScenario(scenario.id, { testCaseIds: [c.id, a.id], signInTestCaseId: a.id });

    expect(saved.cases.map((x) => x.tcId)).toEqual(["TC-C", "TC-A"]);
    expect(saved.signInTestCaseId).toBe(a.id);
    expect(await prisma.scenarioCase.count({ where: { testCaseId: b.id } })).toBe(0);
  });

  it("renames without touching the cases", async () => {
    const { project, a, b } = await setUp();
    const scenario = await scenarioOf(project.id, [a.id, b.id], a.id);

    const renamed = await updateScenario(scenario.id, { name: "  QR payment  " });

    expect(renamed).toMatchObject({ name: "QR payment", signInTestCaseId: a.id });
    expect(renamed.cases.map((x) => x.tcId)).toEqual(["TC-A", "TC-B"]);
  });

  it("lets a case be in several scenarios, each in its own order", async () => {
    const { project, a, b, c } = await setUp();
    await scenarioOf(project.id, [a.id, b.id], null, "Smoke test");
    await scenarioOf(project.id, [c.id, a.id], null, "QR payment");

    const listed = await listScenarios(project.id);

    expect(listed.map((x) => [x.name, x.cases.map((y) => y.tcId)])).toEqual([
      ["Smoke test", ["TC-A", "TC-B"]],
      ["QR payment", ["TC-C", "TC-A"]],
    ]);
  });

  it("leaves out a case in the trash", async () => {
    const { project, a, b } = await setUp();
    const scenario = await scenarioOf(project.id, [a.id, b.id]);
    await prisma.testCase.update({ where: { id: a.id }, data: { deletedAt: new Date() } });

    expect((await listScenarios(project.id))[0]!.cases.map((x) => x.tcId)).toEqual(["TC-B"]);
    expect(await prisma.scenarioCase.count({ where: { scenarioId: scenario.id } })).toBe(2);
  });

  it("refuses another project's case", async () => {
    const { project } = await setUp();
    const other = await createProject("Other");
    const stranger = await createTestCase(other.project.id, other.module.id, "TC-X");

    await expect(
      scenarioOf(project.id, [stranger.id]),
    ).rejects.toThrow(/Only this project's/);
  });

  it("refuses a sign-in case without a script", async () => {
    const { project, module } = await setUp();
    const manual = await createTestCase(project.id, module.id, "TC-M");

    await expect(
      scenarioOf(project.id, [], manual.id),
    ).rejects.toThrow(/sign-in case/);
  });
});

describe("createScenario and deleteScenario", () => {
  it("refuses a second scenario of the same name in a project", async () => {
    const { project } = await setUp();
    const other = await createProject("Other");
    await createScenario(project.id, { name: "Smoke test" });

    await expect(createScenario(project.id, { name: "Smoke test" })).rejects.toMatchObject({ status: 409 });
    await expect(createScenario(other.project.id, { name: "Smoke test" })).resolves.toMatchObject({ name: "Smoke test" });
  });

  it("lists them in the order they were made", async () => {
    const { project } = await setUp();
    for (const name of ["Smoke test", "QR payment", "Refund"]) await createScenario(project.id, { name });

    expect((await listScenarios(project.id)).map((x) => x.name)).toEqual(["Smoke test", "QR payment", "Refund"]);
  });

  it("keeps a deleted scenario's runs, under the name they ran with", async () => {
    const { project, owner, a } = await setUp();
    const scenario = await scenarioOf(project.id, [a.id], null, "QR payment");
    const run = await runScenario(scenario.id, owner.id, { withoutSignIn: true });

    await deleteScenario(scenario.id);

    expect(await prisma.testRun.findUnique({ where: { id: run.id } })).toMatchObject({
      scenarioId: null,
      scenarioName: "QR payment",
    });
    expect(await prisma.testCase.count({ where: { id: a.id } })).toBe(1);
  });
});

describe("runScenario", () => {
  it("runs the smoke cases in order, one at a time, without recording results", async () => {
    const { project, owner, a, b, c } = await setUp();
    const scenario = await scenarioOf(project.id, [c.id, a.id, b.id], a.id);

    const run = await runScenario(scenario.id, owner.id);

    expect(run).toMatchObject({ scenarioName: "Smoke test", recordResults: false, inOrder: true, signInOnce: true, total: 3 });
    const items = await prisma.testRunItem.findMany({
      where: { runId: run.id },
      orderBy: { position: "asc" },
      select: { testCase: { select: { tcId: true } } },
    });
    expect(items.map((item) => item.testCase?.tcId)).toEqual(["TC-C", "TC-A", "TC-B"]);
  });

  it("leaves out a case whose script was removed", async () => {
    const { project, owner, a, b } = await setUp();
    const scenario = await scenarioOf(project.id, [a.id, b.id], null);
    await prisma.automationScript.delete({ where: { testCaseId: a.id } });

    expect((await listScenarios(project.id))[0]!.cases.map((x) => x.hasScript)).toEqual([false, true]);
    expect(await runScenario(scenario.id, owner.id, { withoutSignIn: true })).toMatchObject({ total: 1 });
  });

  it("signs in with the login case in the list when none is chosen", async () => {
    const { project, module, owner, a, b } = await setUp();
    const login = await createTestCase(project.id, module.id, "TC-LOGIN", "Login succeeds with a valid account");
    await prisma.automationScript.create({ data: { testCaseId: login.id, code: "// login", updatedById: owner.id } });
    const scenario = await scenarioOf(project.id, [login.id, a.id, b.id], null);

    expect(await runScenario(scenario.id, owner.id)).toMatchObject({ setupTcId: "TC-LOGIN", signInOnce: true });
  });

  it("runs a list that is only a login case without asking", async () => {
    const { project, module, owner } = await setUp();
    const login = await createTestCase(project.id, module.id, "TC-LOGIN-01", "User logs in with a valid ID and password");
    await prisma.automationScript.create({ data: { testCaseId: login.id, code: "// login", updatedById: owner.id } });
    const scenario = await scenarioOf(project.id, [login.id], null);

    expect(await runScenario(scenario.id, owner.id)).toMatchObject({ total: 1, setupTcId: "TC-LOGIN-01" });
  });

  it("warns, rather than runs, when nothing signs in, until told to run anyway", async () => {
    const { project, owner, a, b } = await setUp();
    const scenario = await scenarioOf(project.id, [a.id, b.id], null);

    await expect(runScenario(scenario.id, owner.id)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/2 Web cases start signed out/),
    });
    expect(await runScenario(scenario.id, owner.id, { withoutSignIn: true })).toMatchObject({
      setupTcId: null,
      total: 2,
    });
  });

  it("does not warn for API cases, which never sign in", async () => {
    const { project, owner, a } = await setUp();
    await prisma.testCase.update({ where: { id: a.id }, data: { platform: "API" } });
    await prisma.runEnvironment.updateMany({ where: { projectId: project.id }, data: { apiBaseUrl: "https://api.example.com" } });
    const scenario = await scenarioOf(project.id, [a.id], null);

    expect(await runScenario(scenario.id, owner.id)).toMatchObject({ total: 1 });
  });

  it("says so when the scenario is empty", async () => {
    const { project, owner } = await setUp();
    const scenario = await scenarioOf(project.id, []);

    await expect(runScenario(scenario.id, owner.id)).rejects.toThrow(/Smoke test has no case with an automation script/);
  });

  it("runs against the environment chosen, but only one of the project's", async () => {
    const { project, owner, a } = await setUp();
    const sit = await prisma.runEnvironment.create({
      data: { projectId: project.id, name: "SIT", webBaseUrl: "https://sit.example.com" },
    });
    const other = await createProject("Other");
    const foreign = await prisma.runEnvironment.create({
      data: { projectId: other.project.id, name: "PROD", webBaseUrl: "https://example.com" },
    });
    const scenario = await scenarioOf(project.id, [a.id], null);

    expect(await runScenario(scenario.id, owner.id, { environmentId: sit.id, withoutSignIn: true })).toMatchObject({
      environmentName: "SIT",
    });
    await expect(
      runScenario(scenario.id, owner.id, { environmentId: foreign.id, withoutSignIn: true }),
    ).rejects.toThrow(/Environment/);
  });

  it("needs a default environment when there are several", async () => {
    const { project, owner, a } = await setUp();
    await prisma.runEnvironment.create({ data: { projectId: project.id, name: "SIT", webBaseUrl: "https://sit.example.com" } });
    const scenario = await scenarioOf(project.id, [a.id], null);

    await expect(runScenario(scenario.id, owner.id)).rejects.toThrow(/default environment/);
  });
});

describe("listProjects", () => {
  it("lists each scenario with the cases that can run", async () => {
    const { project, a, b, c } = await setUp();
    await scenarioOf(project.id, [a.id, b.id], null, "Smoke test");
    await scenarioOf(project.id, [c.id], null, "QR payment");
    await prisma.automationScript.delete({ where: { testCaseId: b.id } });

    const [listed] = await listProjects();

    expect(listed!.scenarios).toEqual([
      expect.objectContaining({ name: "Smoke test", caseCount: 1 }),
      expect.objectContaining({ name: "QR payment", caseCount: 1 }),
    ]);
  });
});
