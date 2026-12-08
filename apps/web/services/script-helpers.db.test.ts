import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { withHelpers } from "./ai-scripts.service";
import { getScriptHelpers, saveScriptHelpers } from "./script-helpers.service";
import { claimNextRun, queueRun } from "./test-run.service";

beforeEach(resetDatabase);

const HELPERS = `const crypto = await import("node:crypto");
const encryptBody = (body: unknown) => ({ enc_data: JSON.stringify(body) });`;

describe("shared helpers", () => {
  it("are saved for the project, and cleared when emptied", async () => {
    const { project } = await createProject();
    expect(await getScriptHelpers(project.id)).toEqual({ code: "", updatedAt: null });

    const saved = await saveScriptHelpers(project.id, `\n${HELPERS}\n\n`);
    expect(saved.code).toBe(HELPERS);
    expect(saved.updatedAt).not.toBeNull();

    expect((await saveScriptHelpers(project.id, "   ")).code).toBe("");
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).scriptHelpers).toBeNull();
  });

  it("turn away import and export, saying what to write instead", async () => {
    const { project } = await createProject();
    await expect(saveScriptHelpers(project.id, 'const a = 1;\nimport crypto from "node:crypto";')).rejects.toThrow(
      /Line 2: .*await import\("node:crypto"\)/,
    );
    await expect(saveScriptHelpers(project.id, "export const a = 1;")).rejects.toThrow(/Line 1: drop "export"/);
    // A dynamic import, or the word in a comment or a name, is fine.
    await expect(saveScriptHelpers(project.id, `${HELPERS}\nconst important = 1; // import later`)).resolves.toBeTruthy();
  });

  it("go to the runner with every run of the project's cases", async () => {
    const { project, module, owner } = await createProject();
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    const env = await prisma.runEnvironment.create({ data: { projectId: project.id, name: "UAT", apiBaseUrl: "https://api.example.test" } });
    await saveScriptHelpers(project.id, HELPERS);
    await queueRun({
      projectId: project.id,
      userId: owner.id,
      environment: { id: env.id, name: "UAT" },
      purpose: "RUN",
      recordResults: true,
      items: [{ testCaseId: testCase.id, code: "await encryptBody({});" }],
    });

    const job = await claimNextRun("test");
    expect(job?.run.helpers).toBe(HELPERS);
  });

  it("are shown to the AI, which is told to call them", () => {
    expect(withHelpers("")).toBe("");
    const prompt = withHelpers(HELPERS);
    expect(prompt).toContain("<shared-helpers>\nconst crypto");
    expect(prompt).toContain("never copy or redefine them");
  });
});
