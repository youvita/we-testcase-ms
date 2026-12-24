import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { createProject, resetDatabase } from "@/test/db";

import { startIaDraft } from "./ai-ia.service";
import { sourceBackground, startExtraction } from "./ai-requirements.service";
import { applyIaProposal, getIa } from "./ia.service";
import {
  addRequirementDocVersion,
  createRequirementDoc,
  listRequirementDocs,
  removeIaSourceRequirements,
} from "./requirement.service";

vi.mock("./claude-connection.service", () => ({
  requireClaudeToken: async () => "test-token",
}));

/** Every prompt sent; the reply is whatever the test queued next. */
const prompts: string[] = [];
const replies: unknown[] = [];
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    return JSON.stringify(replies.shift() ?? { items: [] });
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
  replies.length = 0;
});

async function draft(projectId: string, user: SessionUser, docIds: string[], removeUnmentioned = false) {
  const job = await startIaDraft(projectId, user, { docIds, removeUnmentioned });
  return vi.waitFor(
    async () => {
      const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: job.id } });
      if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      return row;
    },
    { timeout: 5000, interval: 50 },
  );
}

describe("drafting the IA with AI", () => {
  it("drafts a proposal from the FRD with the PRD as background, then redrafts against the applied IA", async () => {
    const { project, owner } = await createProject("WeBill");
    const user: SessionUser = {
      id: owner.id,
      name: owner.name,
      email: owner.email,
      username: null,
      image: null,
      role: "QA",
      isActive: true,
    };
    const prd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "PRD", kind: "PRD", content: "Merchants reconcile monthly.", charCount: 28 },
    });
    const frd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD", kind: "FRD", content: "Payment history and details.", charCount: 28 },
    });

    replies.push({
      items: [
        { code: "1", parentCode: null, level: "Module", name: "Payments" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Payment History", navigationPath: "Home > Payments > Payment History", nextScreen: "Payment History" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Payment Details", steps: ["1. Select a payment", "2. See its details"] },
        { code: "x", level: "Epic", name: "Not a level" },
      ],
    });
    const first = await draft(project.id, user, [prd.id, frd.id]);
    expect(first.status).toBe("SUCCEEDED");
    expect(prompts[0]).toContain("The IA is empty");
    expect(prompts[0]).toContain("<product-background>");
    expect(prompts[0]).toContain("Merchants reconcile monthly.");
    expect(prompts[0]).toContain("Payment history and details.");

    let ia = await getIa(project.id);
    expect(ia.proposal?.origin).toBe("AI");
    expect(ia.proposal?.sources.map((source) => source.title)).toEqual(["PRD", "FRD"]);
    expect(ia.proposal?.items.map((item) => item.code)).toEqual(["1", "1.1", "1.2"]);
    expect(ia.proposal?.items[2]?.steps).toBe("1. Select a payment\n2. See its details");

    // A second draft waits for this one to be dealt with.
    await expect(startIaDraft(project.id, user, { docIds: [frd.id] })).rejects.toThrow(/already a proposed IA/);
    await applyIaProposal(project.id, ia.proposal!.id, owner.id);

    // The FRD's next version: History changes, Details is gone, Refunds is new.
    await addRequirementDocVersion(frd.id, owner.id, { fileName: null, content: "Payment history, filtered, and refunds." });
    replies.push({
      items: [
        { code: "1", parentCode: null, level: "Module", name: "Payments" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Payment History", nextScreen: "Payment History (filtered)" },
        { code: null, parentCode: "1", level: "Feature", name: "Refunds" },
      ],
    });
    const second = await draft(project.id, user, [frd.id], true);
    expect(second.status).toBe("SUCCEEDED");
    expect(prompts[1]).toContain("1.2 | Feature | Payment Details");

    ia = await getIa(project.id);
    expect(ia.proposal?.changes.map((change) => [change.code, change.kind, change.fields])).toEqual([
      ["1.1", "CHANGED", ["nextScreen"]],
      ["1.2", "REMOVED", []],
      ["1.3", "ADDED", []],
    ]);
    // What the FRD did not repeat stays: History keeps its navigation path.
    expect(ia.proposal?.items.find((item) => item.code === "1.1")?.navigationPath).toBe("Home > Payments > Payment History");
  });

  it("only adds and updates unless the documents describe the whole product", async () => {
    const { project, owner } = await createProject();
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const frd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD", kind: "FRD", content: "Login.", charCount: 6 },
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Login" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Sign out" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    await applyIaProposal(project.id, (await getIa(project.id)).proposal!.id, owner.id);

    replies.push({ items: [{ code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", rules: "Locked after 5 tries" }] });
    await draft(project.id, user, [frd.id]);
    const ia = await getIa(project.id);
    expect(ia.proposal?.changes.map((change) => [change.code, change.kind])).toEqual([["1.1", "CHANGED"]]);
  });

  it("gives every feature a priority, none to a module, and keeps a priority already set", async () => {
    const { project, owner } = await createProject();
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const frd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD", kind: "FRD", content: "Login.", charCount: 6 },
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Login", priority: "High" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", priority: "high" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Theme", priority: "P3" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    let ia = await getIa(project.id);
    expect(ia.proposal?.items.map((item) => [item.code, item.priority])).toEqual([
      ["1", ""],
      ["1.1", "High"],
      ["1.2", ""],
    ]);
    await applyIaProposal(project.id, ia.proposal!.id, owner.id);

    // The AI's judgement fills a blank priority, never one already set.
    replies.push({
      items: [
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", priority: "Medium" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Theme", priority: "Low" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    ia = await getIa(project.id);
    expect(ia.proposal?.items.map((item) => [item.code, item.priority])).toEqual([
      ["1", ""],
      ["1.1", "High"],
      ["1.2", "Low"],
    ]);
  });

  it("does not reword what the same text already gave it, and refuses the same file twice", async () => {
    const { project, owner } = await createProject();
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const frd = await createRequirementDoc(project.id, owner.id, {
      title: "FRD",
      kind: "FRD",
      fileName: null,
      content: "Sign in with a code.",
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Login", changeType: "New" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", changeType: "New", rules: "Code expires in 5 minutes", openQuestions: "- Does a resend reset the wrong-code count?" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    await applyIaProposal(project.id, (await getIa(project.id)).proposal!.id, owner.id);

    // The same file again is refused.
    await expect(
      createRequirementDoc(project.id, owner.id, { title: "FRD again", kind: "FRD", fileName: null, content: "Sign in with a code." }),
    ).rejects.toThrow(/same text as "FRD"/);

    // Read again, the AI words it differently and marks it Updated: only the blank priority is taken.
    replies.push({
      items: [
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", changeType: "Updated", rules: "The code is valid for 5 minutes", openQuestions: "- Does a resend reset the wrong-attempt count?", priority: "High" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    const ia = await getIa(project.id);
    expect(ia.proposal?.changes.map((change) => [change.code, change.fields])).toEqual([["1.1", ["priority"]]]);
    const item = ia.proposal?.items.find((entry) => entry.code === "1.1");
    expect(item).toMatchObject({ changeType: "New", rules: "Code expires in 5 minutes", priority: "High" });
  });

  it("keeps an item's Change Type when a new version describes it just as before", async () => {
    const { project, owner } = await createProject();
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const frd = await createRequirementDoc(project.id, owner.id, { title: "FRD", kind: "FRD", fileName: null, content: "Sign in. Sign out." });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Login", changeType: "New" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", changeType: "New", priority: "High" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Sign out", changeType: "New", priority: "Low" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    await applyIaProposal(project.id, (await getIa(project.id)).proposal!.id, owner.id);

    await addRequirementDocVersion(frd.id, owner.id, { fileName: null, content: "Release 2: sign out asks first." });
    replies.push({
      items: [
        { code: "1.1", parentCode: "1", level: "Feature", name: "Sign in", changeType: "Updated" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Sign out", changeType: "Updated", rules: "Asks to confirm" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    const ia = await getIa(project.id);
    expect(ia.proposal?.changes.map((change) => [change.code, change.fields])).toEqual([["1.2", ["changeType", "rules"]]]);
  });

  it("refuses API specs and the IA document as sources", async () => {
    const { project, owner } = await createProject();
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const ia = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "IA", kind: "FRD", iaManaged: true, content: "x", charCount: 1 },
    });
    await expect(startIaDraft(project.id, user, { docIds: [ia.id] })).rejects.toThrow(/Pick a PRD or FRD/);
  });
});

describe("a new release whose documents replace the old ones", () => {
  it("works from the IA as it stands: the old FRD deleted, the new one uploaded fresh and covering only what changed", async () => {
    const { project, owner, module } = await createProject("WeBill");
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const v1 = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD 1.0", kind: "FRD", content: "Release 1.0", charCount: 11 },
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Payments" },
        {
          code: "1.1",
          parentCode: "1",
          level: "Feature",
          name: "Payment History",
          navigationPath: "Home > Payments > Payment History",
          steps: "1. Tap Filter\n2. Pick dates\n3. Tap Apply -> only payments in the range are listed",
          nextScreen: "Payment History",
        },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Payment Details", steps: "1. Select a payment -> its details show" },
        { code: "2", level: "Module", name: "Login" },
        { code: "2.1", parentCode: "2", level: "Feature", name: "Sign in", steps: "1. Enter email and password -> Home" },
      ],
    });
    await draft(project.id, user, [v1.id]);
    await applyIaProposal(project.id, (await getIa(project.id)).proposal!.id, owner.id);
    const history = (await getIa(project.id)).coverage.find((entry) => entry.code === "1.1")!;
    const testCase = await prisma.testCase.create({
      data: { projectId: project.id, moduleId: module.id, tcId: "TC-1", title: "Filter payments" },
    });
    await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: history.requirementId } });

    // Release 2.0: the old FRD is deleted, the new one is a separate upload that
    // only covers what changed — Refunds is new, Payment Details is retired.
    await prisma.requirementDoc.delete({ where: { id: v1.id } });
    const v2 = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD 2.0 (changes)", kind: "FRD", content: "Release 2.0", charCount: 11 },
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Payments" },
        { code: "1.2", parentCode: "1", level: "Feature", name: "Payment Details", changeType: "Removed" },
        { code: null, parentCode: "1", level: "Feature", name: "Refunds", changeType: "New", steps: "1. Tap Refund -> refund form" },
      ],
    });
    expect((await draft(project.id, user, [v2.id])).status).toBe("SUCCEEDED");
    // The AI was shown the IA, not the deleted document.
    expect(prompts.at(-1)).toContain("1.1 | Feature | Payment History");

    const proposal = (await getIa(project.id)).proposal!;
    expect(proposal.changes.map((change) => [change.code, change.kind, change.fields])).toEqual([
      ["1.2", "CHANGED", ["changeType"]],
      ["1.3", "ADDED", []],
    ]);
    // Untouched by the delta: Login, and Payment History with its steps.
    expect(proposal.items.map((item) => item.code)).toEqual(["1", "1.1", "1.2", "1.3", "2", "2.1"]);
    expect(proposal.items.find((item) => item.code === "1.1")?.steps).toContain("Pick dates");
    expect(proposal.sources.map((source) => source.title)).toEqual(["FRD 2.0 (changes)"]);

    await applyIaProposal(project.id, proposal.id, owner.id);
    const link = await prisma.testCaseRequirement.findFirstOrThrow({ where: { testCaseId: testCase.id } });
    expect(link.requirementId).toBe(history.requirementId);
    expect(link.requirementChangedAt).toBeNull();
    const versions = await prisma.iaVersion.findMany({ where: { projectId: project.id, status: "APPLIED" }, orderBy: { version: "asc" } });
    expect(versions.map((v) => (v.sources as { title: string }[]).map((s) => s.title))).toEqual([["FRD 1.0"], ["FRD 2.0 (changes)"]]);
  });

  it("keeps a renamed feature's test cases when the AI takes it for a new item", async () => {
    const { project, owner, module } = await createProject("WeBill");
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    const steps = "1. Tap Filter\n2. Pick dates\n3. Tap Apply -> only payments in the range are listed";
    const v1 = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD 1.0", kind: "FRD", content: "1.0", charCount: 3 },
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Payments" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Payment History", steps, rules: "No payments: empty state" },
      ],
    });
    await draft(project.id, user, [v1.id]);
    await applyIaProposal(project.id, (await getIa(project.id)).proposal!.id, owner.id);
    const old = (await getIa(project.id)).coverage[0]!;
    const testCase = await prisma.testCase.create({
      data: { projectId: project.id, moduleId: module.id, tcId: "TC-1", title: "Filter payments" },
    });
    await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: old.requirementId } });

    // The whole-product FRD 2.0 renames it, and the AI misses that it is the same item.
    const v2 = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "FRD 2.0", kind: "FRD", content: "2.0", charCount: 3 },
    });
    replies.push({
      items: [
        { code: "1", level: "Module", name: "Payments" },
        { code: null, parentCode: "1", level: "Feature", name: "Payments History", steps, rules: "No payments: empty state" },
      ],
    });
    await draft(project.id, user, [v2.id], true);
    const proposal = (await getIa(project.id)).proposal!;
    expect(proposal.changes.map((change) => [change.code, change.kind])).toEqual([
      ["1.1", "REMOVED"],
      ["1.2", "ADDED"],
    ]);

    // Applied as it is: the requirement is recognised by its text and moves to the new Item ID, with its case.
    await applyIaProposal(project.id, proposal.id, owner.id);
    const ia = await getIa(project.id);
    expect(ia.coverage.map((entry) => [entry.code, entry.requirementId, entry.testCases.map((tc) => tc.tcId)])).toEqual([
      ["1.2", old.requirementId, ["TC-1"]],
    ]);
  });
});

describe("an FRD the IA was generated from", () => {
  async function setUp() {
    const { project, owner } = await createProject("WeBill");
    const user: SessionUser = {
      id: owner.id,
      name: owner.name,
      email: owner.email,
      username: null,
      image: null,
      role: "QA",
      isActive: true,
    };
    const frd = await prisma.requirementDoc.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        title: "Payment FRD",
        kind: "FRD",
        content: "Refund amount must not exceed the payment. Error: Amount too high.",
        charCount: 64,
      },
    });
    // Read into requirements before the IA used it.
    await prisma.requirement.create({
      data: { projectId: project.id, docId: frd.id, code: "FR-1", title: "Refund limit", position: 0 },
    });
    replies.push({
      items: [
        { code: "1", parentCode: null, level: "Module", name: "Payments", changeType: "New" },
        { code: "1.1", parentCode: "1", level: "Feature", name: "Refunds", changeType: "New" },
      ],
    });
    await draft(project.id, user, [frd.id]);
    const ia = await getIa(project.id);
    await applyIaProposal(project.id, ia.proposal!.id, owner.id);
    return { project, owner, user, frd };
  }

  it("is marked, is not read into requirements of its own, and its earlier ones can be removed", async () => {
    const { project, user, frd } = await setUp();

    const [doc] = (await listRequirementDocs(project.id)).filter((row) => row.id === frd.id);
    expect(doc).toMatchObject({ iaSource: true, requirementCount: 1 });
    await expect(startExtraction(frd.id, user)).rejects.toThrow(/used to generate the IA/);

    expect(await removeIaSourceRequirements(frd.id)).toEqual({ removed: 1 });
    const [after] = (await listRequirementDocs(project.id)).filter((row) => row.id === frd.id);
    expect(after?.requirementCount).toBe(0);
  });

  it("gives its detail to the AI drafting the IA's test cases, and says when it has a newer version", async () => {
    const { project, owner, frd } = await setUp();
    const ia = await getIa(project.id);
    const iaDoc = await prisma.requirementDoc.findUniqueOrThrow({ where: { id: ia.docId! } });

    const background = await sourceBackground([iaDoc.id]);
    expect(background).toContain("Amount too high");
    expect(background!.indexOf("Payment FRD")).toBeLessThan(background!.indexOf(iaDoc.title));
    expect(ia.outdatedSources).toEqual([]);

    await addRequirementDocVersion(frd.id, owner.id, { fileName: null, content: "Refunds up to the payment amount." });
    expect((await getIa(project.id)).outdatedSources).toEqual([
      { docId: frd.id, title: "Payment FRD", usedVersion: 1, currentVersion: 2, undone: false },
    ]);
  });
  it("keeps the full v1 for drafting when v2 gives only a release's changes, newest first", async () => {
    const { project, owner, user, frd } = await setUp();

    // v2 of the same FRD, with only what this release changes; the IA takes it in.
    await addRequirementDocVersion(frd.id, owner.id, { fileName: null, content: "Release 2: refunds can be partial." });
    replies.push({
      items: [{ code: "1.1", parentCode: "1", level: "Feature", name: "Refunds", changeType: "Updated", rules: "Partial refunds" }],
    });
    await draft(project.id, user, [frd.id]);
    await applyIaProposal(project.id, (await getIa(project.id)).proposal!.id, owner.id);

    const ia = await getIa(project.id);
    const background = (await sourceBackground([ia.docId!]))!;
    // v1 still describes what v2 leaves unchanged; v2 comes first and wins where they disagree.
    expect(background).toContain("Amount too high");
    expect(background.indexOf("Release 2: refunds can be partial.")).toBeLessThan(background.indexOf("Amount too high"));
    expect(background).toContain("the newer one is right");

    // A version the IA has not taken in yet is not given to drafting.
    await addRequirementDocVersion(frd.id, owner.id, { fileName: null, content: "Release 3: refunds by voucher." });
    expect(await sourceBackground([ia.docId!])).not.toContain("Release 3");
  });
});
