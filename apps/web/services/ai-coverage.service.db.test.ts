import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { getDocCoverage, startCoverageCheck } from "./ai-coverage.service";
import { createRequirementDoc, listRequirementDocs } from "./requirement.service";

vi.mock("./claude-connection.service", () => ({ requireClaudeToken: async () => "test-token" }));

const prompts: string[] = [];
const replies: unknown[] = [];
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    const reply = replies.shift() ?? {};
    return typeof reply === "string" ? reply : JSON.stringify(reply);
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
  replies.length = 0;
});

const DR = `---
id: DR-261222-001
title: OTP
---

The code **expires** after 3 minutes.
Five wrong codes lock the account and show "Locked".
An email is sent on lock.`;

async function setup() {
  const { project, module, owner } = await createProject("Loans");
  const user = { ...owner, role: "QA", isActive: true, username: null, image: null } as SessionUser;
  const { id: docId } = await createRequirementDoc(project.id, owner.id, {
    title: "DR-261222-001 OTP",
    kind: "FRD",
    fileName: "DR-261222-001.md",
    content: DR,
  });
  const add = (tcId: string, title: string) => createTestCase(project.id, module.id, tcId, title);
  return {
    project,
    user,
    docId,
    expiry: await add("TC-1", "Code expires"),
    lock: await add("TC-2", "Account locks"),
    message: await add("TC-3", "Locked message"),
    add,
  };
}

const POINTS = {
  points: [
    { section: "1", text: "The OTP expires after 3 minutes", quote: "The code expires after 3 minutes." },
    { section: "", text: "Five wrong OTPs lock the account with a message", quote: "Not the document's words" },
    { section: "", text: "An email is sent when the account locks", quote: "An email is sent on lock." },
  ],
};
const MATCHES = {
  matches: [
    { point: "P1", tcId: "TC-1", covers: "FULL", missing: "" },
    { point: "P2", tcId: "tc-2", covers: "PART", missing: "the message" },
    { point: "P2", tcId: "TC-3", covers: "PART", missing: "the lock" },
    { point: "P9", tcId: "TC-1", covers: "FULL", missing: "" },
    { point: "P3", tcId: "TC-404", covers: "FULL", missing: "" },
  ],
};
const TOGETHER = { points: [{ point: "P2", full: true, missing: "" }] };

async function run(docId: string, user: SessionUser) {
  const { id } = await startCoverageCheck(docId, user, {});
  return vi.waitFor(
    async () => {
      const row = await prisma.aiJob.findUniqueOrThrow({ where: { id } });
      if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      return row;
    },
    { timeout: 5000, interval: 30 },
  );
}

const statuses = async (docId: string) =>
  (await getDocCoverage(docId)).report!.points.map((point) => [point.status, point.missing]);

describe("a document's test coverage", () => {
  it("lists each point with the cases that check it", async () => {
    const { project, docId, user } = await setup();
    expect((await getDocCoverage(docId)).report).toBeNull();
    replies.push(POINTS, MATCHES, TOGETHER);
    const job = await run(docId, user);
    expect(job.error).toBeNull();
    expect(job.summary).toContain("2 of 3 points covered, 0 partly, 1 missing");

    const { report } = await getDocCoverage(docId);
    expect(report).toMatchObject({ docVersion: 1, checked: 3, added: 0 });
    expect(report!.points.map((point) => [point.status, point.testCases.map((row) => row.tcId)])).toEqual([
      ["COVERED", ["TC-1"]],
      ["COVERED", ["TC-2", "TC-3"]],
      ["MISSING", []],
    ]);
    // A quote is found past its Markdown; one that is not the document's is not shown.
    expect(report!.points.map((point) => point.quote !== null)).toEqual([true, false, true]);
    // Only the point covered in parts is asked about again.
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toContain("checked in part by: TC-2, TC-3");
    expect(prompts[2]).not.toContain("P1:");
    expect((await listRequirementDocs(project.id))[0]!.coverage).toEqual({ covered: 2, total: 3 });
  });

  it("follows what happens to the cases afterwards", async () => {
    const { project, docId, user, expiry, message, lock, add } = await setup();
    replies.push(POINTS, MATCHES, TOGETHER);
    await run(docId, user);

    await prisma.testCase.updateMany({ where: { id: { in: [expiry.id, message.id] } }, data: { deletedAt: new Date() } });
    await prisma.testCase.update({ where: { id: lock.id }, data: { steps: "1. Try six codes." } });
    await add("TC-4", "Email on lock");

    expect(await statuses(docId)).toEqual([
      ["MISSING", ""],
      ["PARTLY", "the message"],
      ["MISSING", ""],
    ]);
    const { report } = await getDocCoverage(docId);
    expect(report!.points[1]!.testCases).toMatchObject([{ tcId: "TC-2", full: false, edited: true }]);
    expect(report!.added).toBe(1);
    expect((await listRequirementDocs(project.id))[0]!.coverage).toEqual({ covered: 0, total: 3 });
  });

  it("asks again for an answer that cannot be read or is incomplete, and only for that one", async () => {
    const { docId, user } = await setup();
    replies.push('{"points":[{"text":"It shows "Locked""}]}', POINTS, MATCHES, { points: [] }, TOGETHER);
    const job = await run(docId, user);
    expect(job.error).toBeNull();
    expect(prompts).toHaveLength(5);
    expect(prompts[1]).toContain("could not be read");
    expect(prompts[1]).toContain('write \\" for a quote mark');
    expect(prompts[2]).not.toContain("could not be read");
    expect(await statuses(docId)).toEqual([["COVERED", ""], ["COVERED", ""], ["MISSING", ""]]);
  });

  it("fails rather than call a point missing when an answer cannot be read, keeping the last report", async () => {
    const { docId, user } = await setup();
    replies.push(POINTS, MATCHES, TOGETHER);
    await run(docId, user);
    replies.push(POINTS, { matches: [{ point: "P1", tcId: "TC-1", covers: "MAYBE" }] });
    const failed = await run(docId, user);
    expect(failed).toMatchObject({ status: "FAILED" });
    expect((await statuses(docId))[0]).toEqual(["COVERED", ""]);
  });

  it("refuses a PRD, and a project with no cases", async () => {
    const { project, user, docId } = await setup();
    const prd = await createRequirementDoc(project.id, user.id, { title: "PRD", kind: "PRD", fileName: null, content: "Background" });
    await expect(startCoverageCheck(prd.id, user, {})).rejects.toThrow("PRD");
    await prisma.testCase.updateMany({ where: { projectId: project.id }, data: { deletedAt: new Date() } });
    await expect(startCoverageCheck(docId, user, {})).rejects.toThrow("no test cases");
  });
});
