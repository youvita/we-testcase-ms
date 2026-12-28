import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { decideCoverage, getDocCoverage, startCoverageCheck } from "./ai-coverage.service";
import { decideImpact, getDocImpact, startImpactCheck } from "./ai-impact.service";
import { startGeneration } from "./ai-requirements.service";
import { addRequirementDocVersion, createRequirementDoc, listRequirementDocs } from "./requirement.service";
import { createAssistantDraft, reviewDrafts } from "./test-case-draft.service";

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
    return JSON.stringify(replies.shift() ?? { points: [], affected: [], matches: [], newCases: [], testCases: [] });
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
  replies.length = 0;
  lookPrompts.length = 0;
  looks.length = 0;
});

const DR = "---\nid: DR-261222-001\ntitle: Annuity fee\n---\n\nThe Total is the same every month: 926.35.";

async function setup() {
  const { project, module, owner } = await createProject("Loans");
  const user = { ...owner, role: "QA", isActive: true, username: null, image: null } as SessionUser;
  const { id: docId } = await createRequirementDoc(project.id, owner.id, {
    title: "DR-261222-001 Annuity fee",
    kind: "FRD",
    fileName: "DR-261222-001.md",
    content: DR,
  });
  const req = await prisma.requirement.create({
    data: { docId, projectId: project.id, code: "FR-02", title: "Level payment includes the fee" },
  });
  const total = await prisma.testCase.update({
    where: { id: (await createTestCase(project.id, module.id, "TC-1", "Total each month")).id },
    data: { steps: "1. Open Loan Suggestion.", expectedResult: "Total falls from 933.47 to 918.31.", status: "PASSED" },
  });
  const old = await createTestCase(project.id, module.id, "TC-2", "Fee is added on top");
  const login = await createTestCase(project.id, module.id, "TC-3", "Login");
  return { project, module, user, docId, req, total, old, login };
}

const point = (text: string) => ({ section: "", text, quote: "" });
const suggest = () => {
  replies.push(
    { points: [point("The Total is 926.35 every month"), point("The fee is in the Total"), point("No fee, no change"), point("A login is needed")] },
    {
      matches: [
        // Only the new text checks P1; the old one checked its part of P2 already.
        { point: "P1", tcId: "TC-1", covers: "FULL", missing: "", already: false },
        { point: "P2", tcId: "TC-1", covers: "PART", missing: "the fee's amount", already: true },
        { point: "P2", tcId: "TC-2", covers: "FULL", missing: "", already: true },
        { point: "P4", tcId: "TC-3", covers: "FULL", missing: "" },
      ],
      affected: [
        {
          tcId: "TC-1",
          action: "UPDATE",
          reason: "The Total no longer falls.",
          title: null,
          expectedResult: "Total is 926.35 every month.",
          questions: ["Is the fee charged in grace months?"],
          requirementCodes: ["FR-02", "FR-99"],
        },
        { tcId: "TC-2", action: "REMOVE", reason: "The fee is no longer added on top." },
        { tcId: "TC-404", action: "REMOVE", reason: "Not a case it was shown." },
      ],
    },
    {
      newCases: [
        {
          reason: "Completion condition 7.",
          points: [
            { point: "P2", covers: "PART", missing: "the Total" },
            { point: "P3", covers: "FULL", missing: "" },
            { point: "P4", covers: "FULL", missing: "" },
          ],
          requirementCodes: ["FR-02"],
          module: "Login",
          title: "Schedule is unchanged without the fee",
          steps: ["Untick the fee", "Open the schedule"],
          expectedResult: "Same as before.",
          openQuestions: "",
        },
      ],
    },
    { points: [{ point: "P2", full: true, missing: "" }] },
  );
};

async function finished(jobId: string) {
  return vi.waitFor(
    async () => {
      const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: jobId } });
      if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      return row;
    },
    { timeout: 5000, interval: 30 },
  );
}

async function checked() {
  const ctx = await setup();
  suggest();
  const job = await finished((await startImpactCheck(ctx.docId, ctx.user, {})).id);
  expect(job.error).toBeNull();
  const { review } = await getDocImpact(ctx.docId);
  const idOf = (action: string) => review!.items.find((item) => item.action === action)!.id;
  return { ...ctx, jobId: job.id, review: review!, idOf };
}

describe("checking a document's impact on the test cases", () => {
  it("suggests updates, removals and new cases, and changes nothing by itself", async () => {
    const { project, docId, review, total, old } = await checked();

    expect(prompts[1]).toContain("Total falls from 933.47 to 918.31.");
    expect(prompts[1]).toContain("FR-02: Level payment includes the fee");
    expect(review.checked.map((row) => row.tcId)).toEqual(["TC-1", "TC-2", "TC-3"]);
    expect(review.items.map((item) => [item.action, item.tcId, item.stale])).toEqual([
      ["UPDATE", "TC-1", null],
      ["REMOVE", "TC-2", null],
      ["ADD", null, null],
    ]);
    // What the AI left out stays; a code the document does not have is dropped.
    expect(review.items[0]!.after).toMatchObject({ title: "Total each month", steps: "1. Open Loan Suggestion." });
    expect(review.items[0]!.requirementCodes).toEqual(["FR-02"]);

    expect(await prisma.testCase.findUniqueOrThrow({ where: { id: total.id } })).toMatchObject({
      expectedResult: "Total falls from 933.47 to 918.31.",
    });
    expect(await prisma.testCase.findUnique({ where: { id: old.id } })).not.toBeNull();
    expect(await prisma.testCaseDraft.count()).toBe(0);
    const [doc] = await listRequirementDocs(project.id);
    expect(doc).toMatchObject({ id: docId, devRequestId: "DR-261222-001", impactOpen: 3 });
  });

  it("applies what is accepted: saves the text, trashes the case, drafts the new one", async () => {
    const { project, docId, jobId, user, review, req, total, old } = await checked();
    const result = await decideImpact(docId, user, {
      jobId,
      itemIds: review.items.map((item) => item.id),
      action: "accept",
    });
    expect(result).toEqual({ accepted: 3, created: 0, skipped: 0, left: 0 });

    const updated = await prisma.testCase.findUniqueOrThrow({ where: { id: total.id }, include: { requirements: true } });
    expect(updated).toMatchObject({ expectedResult: "Total is 926.35 every month.", steps: "1. Open Loan Suggestion.", openQuestions: null });
    expect(updated.requirements.map((link) => link.requirementId)).toEqual([req.id]);
    // The question is where the PO reads them.
    expect((await prisma.requirement.findUniqueOrThrow({ where: { id: req.id } })).openQuestions).toContain("grace months");

    const trashed = await prisma.testCase.findFirstOrThrow({ where: { id: old.id, deletedAt: { not: null } } });
    expect(trashed.deletedById).toBe(user.id);

    const draft = await prisma.testCaseDraft.findFirstOrThrow({ where: { projectId: project.id } });
    expect(draft).toMatchObject({
      status: "PENDING",
      title: "Schedule is unchanged without the fee",
      steps: "1. Untick the fee\n2. Open the schedule",
      requirementIds: [req.id],
    });
    expect((await listRequirementDocs(project.id))[0]!.impactOpen).toBe(0);
    expect((await getDocImpact(docId)).review!.items[0]!.decision).toMatchObject({ action: "ACCEPTED", byName: user.name });
  });

  it("saves QA's own wording, and never decides twice", async () => {
    const { docId, jobId, user, total, idOf } = await checked();
    const id = idOf("UPDATE");
    const text = { title: "Total stays level", preconditions: "", steps: "1. Look.", expectedResult: "926.35" };
    // Two people pressing Accept at the same moment: one wins.
    const both = await Promise.all([
      decideImpact(docId, user, { jobId, itemIds: [id], action: "accept", text }),
      decideImpact(docId, user, { jobId, itemIds: [id], action: "skip" }).catch(() => null),
    ]);
    expect(both.reduce((sum, one) => sum + (one?.accepted ?? 0) + (one?.skipped ?? 0), 0)).toBe(1);
    if (both[0].accepted) {
      expect(await prisma.testCase.findUniqueOrThrow({ where: { id: total.id } })).toMatchObject({
        title: "Total stays level",
        expectedResult: "926.35",
      });
    }
  });

  it("leaves a case edited since the check alone", async () => {
    const { docId, jobId, user, total, old, idOf } = await checked();
    await prisma.testCase.update({ where: { id: total.id }, data: { expectedResult: "QA's own fix" } });
    await prisma.testCase.updateMany({ where: { id: old.id }, data: { deletedAt: new Date() } });

    expect((await getDocImpact(docId)).review!.items.map((item) => item.stale)).toEqual(["CHANGED", "GONE", null]);
    expect(
      await decideImpact(docId, user, { jobId, itemIds: [idOf("UPDATE"), idOf("REMOVE")], action: "accept" }),
    ).toEqual({ accepted: 0, created: 0, skipped: 0, left: 2 });
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: total.id } })).expectedResult).toBe("QA's own fix");
    // It can still be cleared off the list.
    expect(await decideImpact(docId, user, { jobId, itemIds: [idOf("UPDATE")], action: "skip" })).toMatchObject({ skipped: 1 });
  });

  it("refuses suggestions from an older version or an earlier check", async () => {
    const { docId, jobId, user, idOf } = await checked();
    await prisma.requirementDoc.update({ where: { id: docId }, data: { version: 2 } });
    await expect(decideImpact(docId, user, { jobId, itemIds: [idOf("ADD")], action: "accept" })).rejects.toThrow(/version 1/);
    await finished((await startImpactCheck(docId, user, {})).id);
    await expect(decideImpact(docId, user, { jobId, itemIds: [idOf("ADD")], action: "accept" })).rejects.toThrow(/checked again/);
  });

  it("fails rather than drop an answer it still cannot read when asked again", async () => {
    const { docId, user } = await setup();
    // Asked three times in all before giving up.
    const unreadable = { affected: [{ tcId: "TC-1", action: "CHANGE IT", reason: "?" }] };
    replies.push({ points: [] }, unreadable, unreadable, unreadable);
    const job = await finished((await startImpactCheck(docId, user, {})).id);
    expect(job).toMatchObject({ status: "FAILED", error: expect.stringContaining("could not be read") });
    expect((await getDocImpact(docId)).review).toBeNull();
  });

  it("reads every case, in batches", async () => {
    const { project, module, docId, user } = await setup();
    for (let n = 10; n < 55; n += 1) await createTestCase(project.id, module.id, `TC-${n}`);
    await finished((await startImpactCheck(docId, user, {})).id);
    expect(prompts).toHaveLength(4); // The points, then 48 cases in twenties; no point, so no new scenarios.
    const { review } = await getDocImpact(docId);
    expect(review!.checked).toHaveLength(48);
    expect(review!.items).toHaveLength(0);
  });
});

describe("the coverage an impact check works out", () => {
  const coverage = async (docId: string) =>
    (await getDocCoverage(docId)).report!.points.map((row) => [
      row.status,
      row.testCases.map((testCase) => testCase.title),
      row.suggested,
      row.drafted,
    ]);

  it("asks for new cases only where the cases leave a gap", async () => {
    await checked();
    // Points, cases, new cases, and whether P2's parts add up: each case is read once.
    expect(prompts).toHaveLength(4);
    const gaps = /<points>[^]*<\/points>/.exec(prompts[2]!)![0];
    expect(gaps).toContain("P2: The fee is in the Total");
    expect(gaps).toContain("Not checked: the fee's amount");
    expect(gaps).toContain("P3: No fee, no change");
    expect(gaps).not.toContain("P1:");
    expect(gaps).not.toContain("P4:");
  });

  it("counts a case the second look finds only once its rewrite is accepted, and writes no case for developers", async () => {
    looks.push([
      { point: "P2", verdict: "COVERED", tcIds: ["TC-1"], why: "The Total would fall." },
      { point: "P3", verdict: "DEVELOPER", tcIds: [], why: "It is not on a screen." },
    ]);
    const { docId, user, jobId, idOf } = await checked();
    // Nothing is left to write a case for, so that is not asked.
    expect(prompts).toHaveLength(2);
    const status = async () => (await getDocCoverage(docId)).report!.points.map((row) => row.status);
    expect(await status()).toEqual(["NEEDS_TEST", "NEEDS_TEST", "NOT_NEEDED", "COVERED"]);
    await decideImpact(docId, user, { jobId, itemIds: [idOf("UPDATE")], action: "accept" });
    expect(await status()).toEqual(["COVERED", "COVERED", "NOT_NEEDED", "COVERED"]);
  });

  it("makes an accepted new case a test case at once for a PO, unless its requirement is not verified", async () => {
    const { docId, user, jobId, idOf } = await checked();
    const po = { ...user, role: "PO" } as SessionUser;
    const cases = await prisma.testCase.count();
    // FR-02 is not verified: it waits, as before.
    expect(await decideImpact(docId, po, { jobId, itemIds: [idOf("ADD")], action: "accept" })).toMatchObject({ accepted: 1, created: 0 });
    expect(await prisma.testCaseDraft.count({ where: { status: "PENDING" } })).toBe(1);
    expect(await prisma.testCase.count()).toBe(cases);

    await prisma.requirement.updateMany({ data: { verifiedAt: new Date() } });
    suggest();
    replies.shift(); // The points are kept.
    const second = await finished((await startImpactCheck(docId, user, {})).id);
    expect(second.error).toBeNull();
    const add = (await getDocImpact(docId)).review!.items.find((item) => item.action === "ADD")!;
    expect(await decideImpact(docId, po, { jobId: second.id, itemIds: [add.id], action: "accept" })).toMatchObject({ accepted: 1, created: 1 });
    expect(await prisma.testCase.count()).toBe(cases + 1);
    expect((await getDocCoverage(docId)).report!.points[2]).toMatchObject({ status: "COVERED" });
  });

  it("accepts a suggestion written while Negative was a test type as a negative case", async () => {
    const { docId, user, jobId, idOf } = await checked();
    const job = await prisma.aiJob.findUniqueOrThrow({ where: { id: jobId } });
    const result = job.result as { items: { action: string; draft: Record<string, unknown> | null }[] };
    for (const item of result.items) if (item.draft) item.draft = { ...item.draft, testType: "NEGATIVE", polarity: undefined };
    await prisma.aiJob.update({ where: { id: jobId }, data: { result: JSON.parse(JSON.stringify(result)) } });
    await decideImpact(docId, user, { jobId, itemIds: [idOf("ADD")], action: "accept" });
    expect(await prisma.testCaseDraft.findFirstOrThrow()).toMatchObject({ testType: "FUNCTIONAL", polarity: "NEGATIVE" });
  });

  it("leaves an accepted new case for the PO when QA accepts it", async () => {
    const { docId, user, jobId, idOf } = await checked();
    await prisma.requirement.updateMany({ data: { verifiedAt: new Date() } });
    expect(await decideImpact(docId, user, { jobId, itemIds: [idOf("ADD")], action: "accept" })).toMatchObject({ accepted: 1, created: 0 });
    expect(await prisma.testCaseDraft.count({ where: { status: "PENDING" } })).toBe(1);
  });

  it("numbers and places a new case by the IA item it tests", async () => {
    const ctx = await setup();
    const blank = { summary: "", navigation: "", nextScreen: "", changeType: "", priority: "", sourceRef: "", notes: "", details: "" };
    const ia = (code: string, parentCode: string | null, level: string, name: string) => ({ ...blank, code, parentCode, level, name });
    await prisma.iaVersion.create({
      data: {
        projectId: ctx.project.id,
        version: 1,
        status: "APPLIED",
        origin: "MANUAL",
        items: [ia("1", null, "MODULE", "Loans"), ia("1.1", "1", "FEATURE", "Loan Suggestion"), ia("1.1.2", "1.1", "SUB_FEATURE", "Fee")],
        createdById: ctx.user.id,
      } as never,
    });
    suggest();
    const newCases = (replies[2] as { newCases: Record<string, unknown>[] }).newCases;
    const [first] = newCases;
    first!.iaItem = "1.1.2";
    first!.requirementCodes = [];
    newCases.push({ ...first, title: "Something the IA has no item for", points: [], iaItem: "9.9" });
    const job = await finished((await startImpactCheck(ctx.docId, ctx.user, {})).id);
    expect(job.error).toBeNull();
    expect(prompts[2]).toContain("1.1.2: Loans > Loan Suggestion > Fee");
    expect(prompts[2]).not.toContain("\n1: Loans");
    const adds = (await getDocImpact(ctx.docId)).review!.items.filter((item) => item.action === "ADD");
    expect(adds.map((item) => [item.tcIdStart, item.place])).toEqual([
      ["TC-1.1.2-", "1.1 Loan Suggestion › 1.1.2 Fee"],
      ["TC-LOGIN-", "Login"],
    ]);

    const po = { ...ctx.user, role: "PO" } as SessionUser;
    const result = await decideImpact(ctx.docId, po, { jobId: job.id, itemIds: adds.map((item) => item.id), action: "accept" });
    expect(result).toMatchObject({ accepted: 2, created: 2 });
    const made = await prisma.testCase.findFirstOrThrow({
      where: { tcId: "TC-1.1.2-01" },
      select: { subModule: true, module: { select: { name: true, folder: { select: { name: true } } } } },
    });
    expect(made).toEqual({ subModule: "1.1.2 Fee", module: { name: "1.1 Loan Suggestion", folder: { name: "Loans" } } });
    expect(await prisma.testCase.count({ where: { tcId: "TC-LOGIN-01" } })).toBe(1);
  });

  it("follows each decision without another check", async () => {
    const { project, docId, jobId, user, idOf } = await checked();
    const job = await prisma.aiJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.summary).toContain("1 of 4 points covered, 4 once the suggestions are accepted");
    // The case to be removed counts for nothing, and a rewrite only for what the old text checked.
    expect(await coverage(docId)).toEqual([
      ["NEEDS_TEST", [], 1, 0],
      ["NEEDS_TEST", ["Total each month"], 1, 0],
      ["NEEDS_TEST", [], 1, 0],
      ["COVERED", ["Login"], 0, 0],
    ]);
    expect((await listRequirementDocs(project.id))[0]!.coverage).toEqual({ covered: 1, total: 4 });

    await decideImpact(docId, user, { jobId, itemIds: [idOf("UPDATE"), idOf("ADD")], action: "accept" });
    expect(await coverage(docId)).toEqual([
      ["COVERED", ["Total each month"], 0, 0],
      ["NEEDS_TEST", ["Total each month"], 0, 1],
      ["NEEDS_TEST", [], 0, 1],
      ["COVERED", ["Login"], 0, 0],
    ]);

    await prisma.requirement.updateMany({ data: { verifiedAt: new Date() } });
    const draft = await prisma.testCaseDraft.findFirstOrThrow();
    await reviewDrafts(project.id, user.id, { ids: [draft.id], action: "accept" });
    const { report } = await getDocCoverage(docId);
    expect(report!.points.map((row) => row.status)).toEqual(["COVERED", "COVERED", "COVERED", "COVERED"]);
    expect(report!.points.flatMap((row) => row.testCases).some((testCase) => testCase.edited)).toBe(false);
    expect(report!.added).toBe(0);
    expect((await listRequirementDocs(project.id))[0]!.coverage).toEqual({ covered: 4, total: 4 });
  });

  it("counts nothing for a skipped suggestion or a rejected draft, and says when QA's wording differs", async () => {
    const { project, docId, jobId, user, idOf } = await checked();
    await decideImpact(docId, user, {
      jobId,
      itemIds: [idOf("UPDATE")],
      action: "accept",
      text: { title: "Total each month", preconditions: "", steps: "1. Look.", expectedResult: "Level." },
    });
    await decideImpact(docId, user, { jobId, itemIds: [idOf("ADD")], action: "accept" });
    const draft = await prisma.testCaseDraft.findFirstOrThrow();
    await reviewDrafts(project.id, user.id, { ids: [draft.id], action: "reject" });
    const { report } = await getDocCoverage(docId);
    expect(report!.points[0]!.testCases).toMatchObject([{ tcId: "TC-1", edited: true }]);
    expect(report!.points[2]).toMatchObject({ status: "NEEDS_TEST", suggested: 0, drafted: 0 });
  });

  it("gives way to a later check of the coverage alone, which keeps the suggestions", async () => {
    const { project, docId, user } = await checked();
    replies.push({ points: [point("One thing")] }, { matches: [{ point: "P1", tcId: "TC-3", covers: "FULL", missing: "" }] });
    await finished((await startCoverageCheck(docId, user, { fresh: true })).id);
    const [doc] = await listRequirementDocs(project.id);
    expect(doc).toMatchObject({ coverage: { covered: 1, total: 1 }, impactOpen: 3 });
  });

  it("keeps its answers, and what waits for review, when the coverage is checked again", async () => {
    const { project, docId, jobId, user, idOf } = await checked();
    const before = await coverage(docId);
    const again = async () => {
      const job = await finished((await startCoverageCheck(docId, user, {})).id);
      expect(job.error).toBeNull();
      return job;
    };
    expect((await again()).summary).toContain("1 of 4 points covered");
    await again();
    expect(prompts).toHaveLength(4);
    expect(await coverage(docId)).toEqual(before);

    // The suggestions still raise it, though the coverage is from a later check.
    await decideImpact(docId, user, { jobId, itemIds: [idOf("UPDATE"), idOf("ADD")], action: "accept" });
    await prisma.requirement.updateMany({ data: { verifiedAt: new Date() } });
    const draft = await prisma.testCaseDraft.findFirstOrThrow();
    await reviewDrafts(project.id, user.id, { ids: [draft.id], action: "accept" });
    const covered = ["COVERED", "COVERED", "COVERED", "COVERED"];
    expect((await coverage(docId)).map(([status]) => status)).toEqual(covered);
    // The new case is read for the other points; what was covered stays covered.
    replies.push({ matches: [] });
    expect((await again()).summary).toContain("4 of 4 points covered");
    expect((await coverage(docId)).map(([status]) => status)).toEqual(covered);
  });

  it("keeps the points and answers when the impact is checked again", async () => {
    const { docId, user, jobId, idOf } = await checked();
    await decideImpact(docId, user, { jobId, itemIds: [idOf("UPDATE")], action: "accept" });
    // The AI wavers: this time TC-1 checks nothing, and TC-3 checks P3.
    replies.push(
      { affected: [], matches: [{ point: "P3", tcId: "TC-3", covers: "PART", missing: "?" }] },
      { newCases: [] },
    );
    const job = await finished((await startImpactCheck(docId, user, {})).id);
    expect(job.error).toBeNull();
    expect((await coverage(docId)).map(([status]) => status)).toEqual(["COVERED", "NEEDS_TEST", "NEEDS_TEST", "COVERED"]);
  });

  it("writes no case for a point a person answered, and keeps the suggestions beside the answer", async () => {
    const { docId, user, jobId, login, idOf } = await checked();
    const points = async () => (await getDocCoverage(docId)).report!.points;
    const before = await points();
    const open = before.filter((one) => one.status !== "COVERED");
    expect(open.length).toBeGreaterThan(1);
    for (const [index, one] of open.entries()) {
      await decideCoverage(docId, user, {
        jobId,
        pointId: one.id,
        ...(index === 0 ? { action: "link", testCaseId: login.id } : { action: "not_needed" }),
      });
    }
    // The answers are on the impact check itself: its suggestions are untouched, and deciding one keeps them.
    await decideImpact(docId, user, { jobId, itemIds: [idOf("REMOVE")], action: "skip" });
    const answered = (await points()).map((one) => [one.status, one.decision?.action ?? null]);
    expect(answered).toEqual(
      before.map((one) => (one === open[0] ? ["COVERED", "LINKED"] : open.includes(one) ? ["NOT_NEEDED", "NOT_NEEDED"] : ["COVERED", null])),
    );

    prompts.length = 0;
    replies.push({ affected: [], matches: before.filter((one) => !open.includes(one)).map((one) => ({ point: one.id, tcId: "TC-2", covers: "FULL", missing: "", already: true })) });
    const again = await finished((await startImpactCheck(docId, user, {})).id);
    expect(again.error).toBeNull();
    expect(prompts.some((prompt) => prompt.includes('"newCases"'))).toBe(false);
    expect((await points()).map((one) => [one.status, one.decision?.action ?? null])).toEqual(answered);
  });

  it("leaves alone an impact check from before it covered this", async () => {
    const { project, docId, user } = await setup();
    await prisma.aiJob.create({
      data: {
        projectId: project.id,
        docId,
        kind: "CHECK_IMPACT",
        status: "SUCCEEDED",
        createdById: user.id,
        result: { docVersion: 1, checked: [], items: [] },
      },
    });
    expect((await getDocCoverage(docId)).report).toBeNull();
    expect((await listRequirementDocs(project.id))[0]).toMatchObject({ coverage: null, impactOpen: 0 });
  });
});

describe("development requests that all have an FR-01", () => {
  async function twoRequests() {
    const { project, module, owner } = await createProject();
    const user = { ...owner, role: "QA", isActive: true, username: null, image: null } as SessionUser;
    const make = async (n: number) => {
      const doc = await createRequirementDoc(project.id, owner.id, {
        title: `DR ${n}`,
        kind: "FRD",
        fileName: null,
        content: `# DR-26122${n}-001 Change ${n}\n\nText ${n}`,
      });
      return prisma.requirement.create({
        data: { docId: doc.id, projectId: project.id, code: "FR-01", title: `Requirement of DR ${n}` },
      });
    };
    return { project, module, user, first: await make(1), second: await make(2) };
  }

  it("links each drafted case to its own document's requirement", async () => {
    const { project, user, first, second } = await twoRequests();
    const reply = (title: string) => ({
      testCases: [{ requirementCodes: ["FR-01"], module: "M", title, steps: ["Go"], expectedResult: "Ok" }],
    });
    replies.push(reply("Case one"), reply("Case two"));
    const job = await startGeneration(project.id, user, { requirementIds: [first.id, second.id], depth: "essential" });
    await finished(job.id);

    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Requirement of DR 1");
    expect(prompts[0]).not.toContain("Requirement of DR 2");
    const drafts = await prisma.testCaseDraft.findMany({ orderBy: { title: "asc" } });
    expect(drafts.map((draft) => draft.requirementIds)).toEqual([[first.id], [second.id]]);
  });

  it("does not guess which one Ask AI means by a code alone", async () => {
    const { project, user, first } = await twoRequests();
    const draft = { moduleName: "M", title: "A case" };
    await expect(createAssistantDraft(project.id, user.id, { ...draft, requirementIds: ["FR-01"] })).rejects.toThrow(/more than one document/);
    const { id } = await createAssistantDraft(project.id, user.id, { ...draft, requirementIds: [first.id] });
    expect((await prisma.testCaseDraft.findUniqueOrThrow({ where: { id } })).requirementIds).toEqual([first.id]);
  });

  it("saves the Builder's labels in English, in a new version too", async () => {
    const { user, docId } = await setup();
    const korean = DR.replace("The Total", "## 요구사항\n\nThe Total");
    await addRequirementDocVersion(docId, user.id, { fileName: null, content: korean });
    const doc = await prisma.requirementDoc.findUniqueOrThrow({ where: { id: docId } });
    expect(doc.content).toContain("## Requirements\n");
    expect(doc.charCount).toBe(doc.content.length);
    // The same file again is still the same text.
    await expect(addRequirementDocVersion(docId, user.id, { fileName: null, content: korean })).rejects.toThrow(/same as the current/);

    replies.push({ points: [point("The Total is level")] });
    await finished((await startImpactCheck(docId, user, {})).id);
    expect(prompts.at(-1)).toContain("- Write in English.");
  });

  it("refuses another request as a new version of this one", async () => {
    const { user, docId } = await setup();
    const other = DR.replace("DR-261222-001", "DR-261224-003");
    await expect(addRequirementDocVersion(docId, user.id, { fileName: null, content: other })).rejects.toThrow(
      /This file is DR-261224-003, but this document holds DR-261222-001/,
    );
    const doc = await prisma.requirementDoc.findUniqueOrThrow({ where: { id: docId } });
    expect([doc.version, doc.content]).toEqual([1, DR]);
    // A corrected file of the same request goes in.
    await addRequirementDocVersion(docId, user.id, { fileName: null, content: DR.replace("926.35", "926.36") });
  });

  it("refuses the same request twice, however it was exported", async () => {
    const { project, user, docId } = await setup();
    expect(docId).toBeTruthy();
    await expect(
      createRequirementDoc(project.id, user.id, {
        title: "dev-request",
        kind: "FRD",
        fileName: "dev-request.md",
        content: "# DR-261222-001 Annuity fee\n\nThe same request from its bundle.",
      }),
    ).rejects.toThrow(/Upload new version/);
  });
});
