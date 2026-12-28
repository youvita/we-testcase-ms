import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { decideCoverage, getDocCoverage, startCoverageCheck } from "./ai-coverage.service";
import { createRequirementDoc, listRequirementDocs } from "./requirement.service";

vi.mock("./claude-connection.service", () => ({ requireClaudeToken: async () => "test-token" }));

const prompts: string[] = [];
const replies: unknown[] = [];
/** The second look at open points: a test to write for each, unless a test queues another answer. */
const lookPrompts: string[] = [];
const looks: unknown[][] = [];
const answerLook = (prompt: string) => {
  lookPrompts.push(prompt);
  const ids = [.../<points>[^]*?<\/points>/.exec(prompt)![0].matchAll(/^(P\d+):/gm)].map((found) => found[1]);
  const given = (looks.shift() ?? []) as { point: string }[];
  return JSON.stringify({
    looks: ids.map((point) => ({ why: "", verdict: "TEST", tcIds: [], ...given.find((one) => one.point === point), point })),
  });
};
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    if (prompt.startsWith("Second look.")) return answerLook(prompt);
    prompts.push(prompt);
    const reply = replies.shift() ?? {};
    return typeof reply === "string" ? reply : JSON.stringify(reply);
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
  replies.length = 0;
  lookPrompts.length = 0;
  looks.length = 0;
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

async function run(docId: string, user: SessionUser, fresh = false) {
  const { id } = await startCoverageCheck(docId, user, { fresh });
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
    expect(job.summary).toContain("2 of 3 points covered, 1 needs a test");

    const { report } = await getDocCoverage(docId);
    expect(report).toMatchObject({ docVersion: 1, checked: 3, added: 0 });
    expect(report!.points.map((point) => [point.status, point.testCases.map((row) => row.tcId)])).toEqual([
      ["COVERED", ["TC-1"]],
      ["COVERED", ["TC-2", "TC-3"]],
      ["NEEDS_TEST", []],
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
      ["NEEDS_TEST", ""],
      ["NEEDS_TEST", "the message"],
      ["NEEDS_TEST", ""],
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
    expect(await statuses(docId)).toEqual([["COVERED", ""], ["COVERED", ""], ["NEEDS_TEST", ""]]);
  });

  it("fails rather than call a point missing when an answer cannot be read, keeping the last report", async () => {
    const { docId, user } = await setup();
    replies.push(POINTS, MATCHES, TOGETHER);
    await run(docId, user);
    replies.push(POINTS, { matches: [{ point: "P1", tcId: "TC-1", covers: "MAYBE" }] });
    const failed = await run(docId, user, true);
    expect(failed).toMatchObject({ status: "FAILED" });
    expect((await statuses(docId))[0]).toEqual(["COVERED", ""]);
  });

  it("gives the same answer when nothing changed, however often it is asked", async () => {
    const { docId, user } = await setup();
    replies.push(POINTS, MATCHES, { points: [{ point: "P2", full: false, missing: "the count" }] });
    await run(docId, user);
    const first = (await getDocCoverage(docId)).report!.points;
    for (let n = 0; n < 3; n += 1) {
      const job = await run(docId, user);
      expect(job.error).toBeNull();
      expect(job.summary).toContain("No test case was added or edited");
      expect((await getDocCoverage(docId)).report!.points).toEqual(first);
    }
    expect(prompts).toHaveLength(3);
  });

  it("reads only new and edited cases, and keeps the other answers", async () => {
    const { docId, user, message, add } = await setup();
    replies.push(POINTS, MATCHES, TOGETHER);
    await run(docId, user);
    await add("TC-4", "Email on lock");
    await prisma.testCase.update({ where: { id: message.id }, data: { expectedResult: "Something else." } });
    replies.push({ matches: [{ point: "P3", tcId: "TC-4", covers: "FULL", missing: "" }] });
    const job = await run(docId, user);
    expect(job.summary).toContain("Read 2 new or edited test cases");
    expect(prompts).toHaveLength(4);
    expect(prompts[3]).toContain("TC-4");
    expect(prompts[3]).toContain("TC-3");
    expect(prompts[3]).not.toContain("=== TC-1");
    expect(prompts[3]).toContain("P1: The OTP expires after 3 minutes");
    expect(await statuses(docId)).toEqual([["COVERED", ""], ["NEEDS_TEST", "the message"], ["COVERED", ""]]);
    expect((await getDocCoverage(docId)).report!.added).toBe(0);
  });

  it("starts over when asked, or when the document changed", async () => {
    const { docId, user } = await setup();
    replies.push(POINTS, MATCHES, TOGETHER);
    await run(docId, user);
    replies.push({ points: [{ section: "", text: "Another reading", quote: "" }] });
    await run(docId, user, true).catch(() => null);
    expect(prompts[3]).toContain("List every point");
    replies.length = 0;
    await prisma.requirementDoc.update({ where: { id: docId }, data: { version: 2 } });
    replies.push(POINTS, MATCHES, TOGETHER);
    await run(docId, user);
    expect(await statuses(docId)).toHaveLength(3);
  });

  describe("the second look at what no case covers", () => {
    const look = (point: string, verdict: string, tcIds: string[] = [], why = "") => ({ point, verdict, tcIds, why });

    it("finds a case that checks a point by its outcome, and says what is for a developer", async () => {
      const { project, docId, user } = await setup();
      replies.push(POINTS, { matches: [MATCHES.matches[0]] });
      looks.push([look("P2", "COVERED", ["TC-1"], "The code would not expire."), look("P3", "DEVELOPER", [], "The email is only logged.")]);
      const job = await run(docId, user);
      expect(job.summary).toContain("2 of 2 points covered, 0 need a test. 1 not needed.");
      // Only the open points, with the cases about this document and where QA tests.
      expect(lookPrompts).toHaveLength(1);
      expect(lookPrompts[0]).not.toContain("P1: ");
      expect(lookPrompts[0]).toContain("=== TC-1");
      expect(lookPrompts[0]).not.toContain("=== TC-2");
      expect(lookPrompts[0]).toContain("nobody tests here");

      const { report } = await getDocCoverage(docId);
      expect(report!.points[1]).toMatchObject({ status: "COVERED", testCases: [{ tcId: "TC-1", full: true, linked: false }] });
      expect(report!.points[2]).toMatchObject({ status: "NOT_NEEDED", developerOnly: "The email is only logged.", decision: null });
      expect((await listRequirementDocs(project.id))[0]!.coverage).toEqual({ covered: 2, total: 2 });

      // Checked again with nothing changed: the same, and not asked again.
      await run(docId, user);
      expect(lookPrompts).toHaveLength(1);
      expect((await getDocCoverage(docId)).report!.points).toEqual(report!.points);
    });

    it("lets QA put back what it left to developers", async () => {
      const { docId, user } = await setup();
      replies.push(POINTS, { matches: [MATCHES.matches[0]] });
      looks.push([look("P3", "DEVELOPER")]);
      await run(docId, user);
      const { jobId } = (await getDocCoverage(docId)).report!;
      const { report } = await decideCoverage(docId, user, { action: "needs_test", jobId, pointId: "P3" });
      expect(report!.points[2]).toMatchObject({ status: "NEEDS_TEST", developerOnly: null, decision: { action: "NEEDS_TEST" } });
      await run(docId, user);
      expect((await statuses(docId))[2]).toEqual(["NEEDS_TEST", ""]);
      const again = (await getDocCoverage(docId)).report!.jobId;
      await decideCoverage(docId, user, { action: "undo", jobId: again, pointId: "P3" });
      expect((await statuses(docId))[2]).toEqual(["NOT_NEEDED", ""]);
    });

    it("does not take a case it was not shown as proof, and looks again once a case changed", async () => {
      const { docId, user, expiry } = await setup();
      replies.push(POINTS, { matches: MATCHES.matches.slice(0, 3) }, { points: [{ point: "P2", full: false, missing: "the count" }] });
      looks.push([look("P2", "COVERED", ["TC-2", "TC-3"]), look("P3", "COVERED", ["TC-404"])]);
      await run(docId, user);
      expect(await statuses(docId)).toEqual([["COVERED", ""], ["COVERED", ""], ["NEEDS_TEST", ""]]);
      await prisma.testCase.update({ where: { id: expiry.id }, data: { expectedResult: "Expired, and an email is sent." } });
      replies.push({ matches: [{ point: "P1", tcId: "TC-1", covers: "FULL", missing: "" }] });
      looks.push([look("P3", "COVERED", ["TC-1"])]);
      await run(docId, user);
      expect(lookPrompts).toHaveLength(2);
      expect(lookPrompts[1]).not.toContain("P2: ");
      expect(await statuses(docId)).toEqual([["COVERED", ""], ["COVERED", ""], ["COVERED", ""]]);
    });
  });

  describe("a person's own answers", () => {
    async function checked() {
      const all = await setup();
      replies.push(POINTS, { matches: MATCHES.matches.slice(0, 2) });
      await run(all.docId, all.user);
      const { jobId } = (await getDocCoverage(all.docId)).report!;
      return { ...all, jobId };
    }

    it("links a case, marks a point as not needed, and undoes both", async () => {
      const { project, docId, user, lock, jobId } = await checked();
      expect(await statuses(docId)).toEqual([["COVERED", ""], ["NEEDS_TEST", "the message"], ["NEEDS_TEST", ""]]);

      const { report } = await decideCoverage(docId, user, { action: "link", jobId, pointId: "P2", testCaseId: lock.id });
      expect(report!.points[1]).toMatchObject({ status: "COVERED", decision: { action: "LINKED", byName: user.name } });
      // The AI had it as a part: shown once, as the whole.
      expect(report!.points[1]!.testCases).toMatchObject([{ tcId: "TC-2", full: true, linked: true, edited: false }]);
      await decideCoverage(docId, user, { action: "not_needed", jobId, pointId: "P3" });
      expect(await statuses(docId)).toEqual([["COVERED", ""], ["COVERED", ""], ["NOT_NEEDED", ""]]);
      expect((await listRequirementDocs(project.id))[0]!.coverage).toEqual({ covered: 2, total: 2 });
      expect(await prisma.testCaseRequirement.count()).toBe(0);

      for (const pointId of ["P2", "P3"]) await decideCoverage(docId, user, { action: "undo", jobId, pointId });
      expect(await statuses(docId)).toEqual([["COVERED", ""], ["NEEDS_TEST", "the message"], ["NEEDS_TEST", ""]]);
    });

    it("keeps them when checked again, started over, or for a new version", async () => {
      const { docId, user, lock, expiry, jobId } = await checked();
      await decideCoverage(docId, user, { action: "link", jobId, pointId: "P3", testCaseId: expiry.id });
      await decideCoverage(docId, user, { action: "not_needed", jobId, pointId: "P2" });
      const kept = [["COVERED", ""], ["NOT_NEEDED", ""], ["COVERED", ""]];

      // Editing the linked case does not end the link, but says so.
      await prisma.testCase.update({ where: { id: expiry.id }, data: { steps: "1. Something new." } });
      replies.push({ matches: [{ point: "P1", tcId: "TC-1", covers: "FULL", missing: "" }] });
      const again = await run(docId, user);
      expect(again.summary).toContain("2 of 2 points covered, 0 need a test. 1 not needed.");
      expect(await statuses(docId)).toEqual(kept);
      expect((await getDocCoverage(docId)).report!.points[2]!.testCases).toMatchObject([{ linked: true, edited: true }]);

      // Listed anew in other words and another order: found by the document's own words, or the same text.
      const reworded = { points: [{ ...POINTS.points[2], text: "Locking sends an email" }, POINTS.points[1], POINTS.points[0]] };
      const matches = { matches: [{ point: "P3", tcId: "TC-1", covers: "FULL", missing: "" }] };
      replies.push(reworded, matches);
      await run(docId, user, true);
      expect(await statuses(docId)).toEqual([kept[2], kept[1], kept[0]]);
      await prisma.requirementDoc.update({ where: { id: docId }, data: { version: 2 } });
      replies.push(reworded, matches);
      await run(docId, user);
      expect(await statuses(docId)).toEqual([kept[2], kept[1], kept[0]]);
      expect(lock.id).toBeTruthy();
    });

    it("ends a link when its case is deleted", async () => {
      const { docId, user, lock, jobId } = await checked();
      await decideCoverage(docId, user, { action: "link", jobId, pointId: "P3", testCaseId: lock.id });
      await prisma.testCase.update({ where: { id: lock.id }, data: { deletedAt: new Date() } });
      const { report } = await getDocCoverage(docId);
      expect(report!.points[2]).toMatchObject({ status: "NEEDS_TEST", decision: null, testCases: [] });
    });

    it("refuses another project's case, an older check, and a check still running", async () => {
      const { project, docId, user, jobId } = await checked();
      const other = await createProject("Other");
      const foreign = await createTestCase(other.project.id, other.module.id, "TC-1", "Elsewhere");
      const link = { action: "link" as const, jobId, pointId: "P3", testCaseId: foreign.id };
      await expect(decideCoverage(docId, user, link)).rejects.toThrow("Test case");
      const busy = await prisma.aiJob.create({
        data: { projectId: project.id, docId, kind: "CHECK_IMPACT", status: "RUNNING", createdById: user.id },
      });
      const skip = { action: "not_needed" as const, jobId, pointId: "P3" };
      await expect(decideCoverage(docId, user, skip)).rejects.toThrow("being checked");
      await prisma.aiJob.delete({ where: { id: busy.id } });
      await run(docId, user);
      await expect(decideCoverage(docId, user, skip)).rejects.toThrow("checked again since");
    });
  });

  it("refuses a PRD, and a project with no cases", async () => {
    const { project, user, docId } = await setup();
    const prd = await createRequirementDoc(project.id, user.id, { title: "PRD", kind: "PRD", fileName: null, content: "Background" });
    await expect(startCoverageCheck(prd.id, user, {})).rejects.toThrow("PRD");
    await prisma.testCase.updateMany({ where: { projectId: project.id }, data: { deletedAt: new Date() } });
    await expect(startCoverageCheck(docId, user, {})).rejects.toThrow("no test cases");
  });
});
