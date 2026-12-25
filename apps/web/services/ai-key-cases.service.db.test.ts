import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { testCaseQuerySchema } from "@/lib/validations";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { batchByArea, getKeyCaseState, keyLimit, saveKeyCases, startKeyCaseSuggestion } from "./ai-key-cases.service";
import { listTestCases, setCaseLabels } from "./test-case.service";

vi.mock("./claude-connection.service", () => ({
  requireClaudeToken: async () => "test-token",
}));

const prompts: string[] = [];
const replies: unknown[] = [];
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    return JSON.stringify(replies.shift() ?? { labels: [], keyCases: [] });
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
  replies.length = 0;
});

async function setup() {
  const { project, module, owner } = await createProject();
  const user: SessionUser = {
    id: owner.id,
    name: owner.name,
    email: owner.email,
    username: null,
    image: null,
    role: "QA",
    isActive: true,
  };
  const add = (tcId: string, title: string) => createTestCase(project.id, module.id, tcId, title);
  return {
    project,
    user,
    ok: await add("TC-1", "Sign in succeeds"),
    wrong: await add("TC-2", "Wrong password is refused"),
    sort: await add("TC-3", "List sorts by name"),
  };
}

const list = async (projectId: string, query: Record<string, string>) =>
  (await listTestCases(projectId, testCaseQuerySchema.parse(query))).items.map((item) => item.tcId);

async function finished(jobId: string) {
  await vi.waitFor(
    async () => {
      const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: jobId } });
      expect(row.status).toBe("SUCCEEDED");
    },
    { timeout: 5000, interval: 50 },
  );
}

describe("batching", () => {
  it("keeps areas whole up to 60 cases, and loses none", () => {
    const rows = [...Array(130).fill("big"), ...Array(20).fill("a"), ...Array(30).fill("b"), ...Array(20).fill("c")];
    expect(batchByArea(rows, (row) => row).map((batch) => batch.length)).toEqual([60, 60, 10, 50, 20]);
  });

  it("limits key cases to a small share, two at least", () => {
    expect([keyLimit(1), keyLimit(5), keyLimit(60)]).toEqual([1, 2, 8]);
  });
});

describe("suggesting key cases", () => {
  it("saves only what QA kept, and leaves what a person set", async () => {
    const { project, user, ok, wrong, sort } = await setup();
    await setCaseLabels(project.id, { ids: [sort.id], polarity: "NEGATIVE" });

    replies.push({
      labels: [
        { tcId: "TC-1", polarity: "POSITIVE" },
        { tcId: "TC-2", polarity: "POSITIVE" },
        { tcId: "TC-3", polarity: "POSITIVE" },
        { tcId: "TC-404", polarity: "POSITIVE" },
      ],
      // One over the limit of 2: the last is dropped.
      keyCases: [
        { tcId: "TC-1", reason: "Nobody gets in" },
        { tcId: "TC-2", reason: "Anyone gets in" },
        { tcId: "TC-3", reason: "Not needed" },
      ],
    });
    const job = await startKeyCaseSuggestion(project.id, user, {});
    await finished(job.id);

    const state = await getKeyCaseState(project.id);
    expect(state).toMatchObject({ total: 3, keyCount: 0, unlabelled: 2 });
    expect(state.suggestions.map((item) => [item.tcId, item.polarity, item.key])).toEqual([
      ["TC-1", "POSITIVE", true],
      ["TC-2", "POSITIVE", true],
    ]);
    // Nothing saved yet.
    expect(await list(project.id, { key: "yes" })).toEqual([]);

    const before = await prisma.testCase.findUniqueOrThrow({ where: { id: ok.id } });
    // QA drops TC-2 as key and flips its label.
    const saved = await saveKeyCases(project.id, {
      jobId: job.id,
      keyIds: [ok.id],
      positiveIds: [ok.id, sort.id],
      negativeIds: [wrong.id],
    });
    expect(saved).toEqual({ key: 1, labelled: 2 });
    expect(await list(project.id, { key: "yes" })).toEqual(["TC-1"]);
    expect(await list(project.id, { polarity: "NEGATIVE" })).toEqual(["TC-2", "TC-3"]);
    expect(await list(project.id, { polarity: "NONE" })).toEqual([]);
    const after = await prisma.testCase.findUniqueOrThrow({ where: { id: ok.id } });
    expect(after.updatedAt).toEqual(before.updatedAt);

    // Reviewed: what was dropped does not come back, nor can it be saved twice.
    expect((await getKeyCaseState(project.id)).suggestions).toEqual([]);
    await expect(
      saveKeyCases(project.id, { jobId: job.id, keyIds: [wrong.id], positiveIds: [], negativeIds: [] }),
    ).rejects.toThrow("already reviewed");
  });

  it("asks nothing when every case is labelled and enough are key", async () => {
    const { project, user, ok, wrong, sort } = await setup();
    await setCaseLabels(project.id, { ids: [ok.id, sort.id], polarity: "POSITIVE" });
    await setCaseLabels(project.id, { ids: [wrong.id], polarity: "NEGATIVE" });
    await setCaseLabels(project.id, { ids: [ok.id, wrong.id], isKey: true });
    await finished((await startKeyCaseSuggestion(project.id, user, {})).id);
    expect(prompts).toEqual([]);
  });
});

describe("labelling by hand", () => {
  it("changes only what is named, only in the project, and not in the Trash", async () => {
    const { project, ok, wrong } = await setup();
    const other = await setup();
    await prisma.testCase.update({ where: { id: wrong.id }, data: { deletedAt: new Date() } });
    await setCaseLabels(project.id, { ids: [ok.id], polarity: "POSITIVE" });
    expect(await setCaseLabels(project.id, { ids: [ok.id, wrong.id, other.ok.id], isKey: true })).toEqual({ updated: 1 });
    const row = await prisma.testCase.findUniqueOrThrow({ where: { id: ok.id } });
    expect([row.polarity, row.isKey]).toEqual(["POSITIVE", true]);
    await setCaseLabels(project.id, { ids: [ok.id], polarity: null });
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: ok.id } })).polarity).toBeNull();
  });
});
