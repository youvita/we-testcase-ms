import { readFile } from "node:fs/promises";

import JSZip from "jszip";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";
import type { RawIaItem } from "@/utils/ia-tree";

import { startExtraction } from "./ai-requirements.service";
import {
  addIaItem,
  applyIaProposal,
  createIaProposal,
  discardIaProposal,
  getIa,
  listIaVersions,
  moveIaItem,
  removeIaItem,
  startIaEdit,
  updateIaItem,
} from "./ia.service";
import { fillIaRows, importIaWorkbook } from "./ia-template.service";
import { assertUploadedDoc, listRequirementDocs } from "./requirement.service";
import { getStoryboard } from "./storyboard.service";

beforeEach(resetDatabase);

const FIRST: RawIaItem[] = [
  { level: "MODULE", code: "1", name: "Payments" },
  {
    level: "FEATURE",
    code: "1.1",
    name: "Payment History",
    navigationPath: "Home > Payments > Payment History",
    steps: "1. Tap Filter\n2. Tap Apply -> only payments in range are listed",
    nextScreen: "Payment History",
  },
  { level: "FEATURE", code: "1.2", name: "Payment Details", navigationPath: "Payment History > select a payment", nextScreen: "Payment Details" },
  { level: "MODULE", code: "2", name: "Login" },
  { level: "FEATURE", code: "2.1", name: "Sign in", navigationPath: "Login", nextScreen: "Home" },
];

async function setUp() {
  const { project, module } = await createProject("WeBill");
  const qa = await createUser("QA");
  const first = await createIaProposal(project.id, qa.id, { origin: "AI", items: FIRST });
  const applied = await applyIaProposal(project.id, first.id, qa.id);
  return { project, module, qa, applied };
}

const requirementsOf = (docId: string) =>
  prisma.requirement.findMany({
    where: { docId },
    orderBy: { position: "asc" },
    select: { id: true, code: true, title: true, section: true, change: true, status: true, previous: true },
  });

describe("applying an IA", () => {
  it("writes the IA document and one requirement per item below module level, coded by Item ID", async () => {
    const { project, applied } = await setUp();

    expect(applied.version.version).toBe(1);
    const doc = await prisma.requirementDoc.findUniqueOrThrow({ where: { id: applied.docId } });
    expect(doc).toMatchObject({ iaManaged: true, kind: "FRD", version: 1, title: "WeBill — IA" });
    expect((await requirementsOf(doc.id)).map((req) => [req.code, req.title, req.section])).toEqual([
      ["1.1", "Payment History", "Module 1: Payments"],
      ["1.2", "Payment Details", "Module 1: Payments"],
      ["2.1", "Sign in", "Module 2: Login"],
    ]);

    const ia = await getIa(project.id);
    expect(ia.current?.items.map((item) => item.code)).toEqual(["1", "1.1", "1.2", "2", "2.1"]);
    expect(ia.proposal).toBeNull();
    expect(ia.coverage.map((entry) => entry.code)).toEqual(["1.1", "1.2", "2.1"]);

    // The document is the storyboard's too.
    const docs = await listRequirementDocs(project.id);
    expect(docs[0]).toMatchObject({ iaManaged: true, hasStoryboard: true });
    const board = await getStoryboard(doc.id);
    expect(board.items.find((item) => item.id === "1.1")?.requirementId).toBe(ia.coverage[0]!.requirementId);
  });

  it("compares a new version with the last: changed cases are flagged, rejected changes are left out", async () => {
    const { project, module, qa, applied } = await setUp();
    const [history] = await requirementsOf(applied.docId);
    const testCase = await createTestCase(project.id, module.id, "TC-1", "Filter payments");
    await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: history!.id } });

    const proposal = await createIaProposal(project.id, qa.id, {
      origin: "AI",
      items: [
        { level: "MODULE", code: "1", name: "Payments" },
        { ...FIRST[1]!, nextScreen: "Payment History (filtered)" },
        // 1.2 dropped.
        { level: "FEATURE", code: "1.3", name: "Refunds" },
        { level: "FEATURE", code: "1.4", name: "Disputes" },
        { level: "MODULE", code: "2", name: "Login" },
        FIRST[4]!,
      ],
    });
    expect(proposal.changes.map((change) => [change.code, change.kind])).toEqual([
      ["1.1", "CHANGED"],
      ["1.2", "REMOVED"],
      ["1.3", "ADDED"],
      ["1.4", "ADDED"],
    ]);
    expect((await getIa(project.id)).affectedCases).toBe(1);

    const result = await applyIaProposal(project.id, proposal.id, qa.id, { reject: ["1.4"] });
    expect(result.version.version).toBe(2);
    expect(result.version.items.map((item) => item.code)).toEqual(["1", "1.1", "1.3", "2", "2.1"]);
    expect(result.requirements).toMatchObject({ added: 1, changed: 1, missing: 1 });

    const requirements = await requirementsOf(applied.docId);
    expect(requirements.map((req) => [req.code, req.change])).toEqual([
      ["1.1", "CHANGED"],
      ["1.2", "MISSING"],
      ["1.3", "ADDED"],
      ["2.1", "UNCHANGED"],
    ]);
    const link = await prisma.testCaseRequirement.findFirstOrThrow({ where: { testCaseId: testCase.id } });
    expect(link.requirementChangedAt).not.toBeNull();
    expect(link.requirementId).toBe(history!.id);

    const doc = await prisma.requirementDoc.findUniqueOrThrow({ where: { id: applied.docId } });
    expect(doc.version).toBe(2);
    expect(await prisma.requirementDocVersion.count({ where: { docId: doc.id } })).toBe(1);

    const versions = await listIaVersions(project.id);
    expect(versions.map((v) => [v.version, v.added, v.changed, v.removed])).toEqual([
      [2, 1, 1, 1],
      [1, 5, 0, 0],
    ]);
  });

  it("removes the requirement of an item marked Removed, keeps the item, and flags its accepted cases", async () => {
    const { project, module, qa, applied } = await setUp();
    const [, details] = await requirementsOf(applied.docId);
    const testCase = await createTestCase(project.id, module.id, "TC-1", "Open a payment");
    await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: details!.id } });

    const proposal = await createIaProposal(project.id, qa.id, {
      origin: "AI",
      items: FIRST.map((item) => (item.code === "1.2" ? { ...item, changeType: "Removed" } : item)),
    });
    expect(proposal.changes.map((change) => [change.code, change.kind])).toEqual([["1.2", "CHANGED"]]);
    expect((await getIa(project.id)).affectedCases).toBe(1);
    await applyIaProposal(project.id, proposal.id, qa.id);

    // Approved on the proposal: removed now, not left "not found" for a second check.
    const removed = await prisma.requirement.findUniqueOrThrow({ where: { id: details!.id } });
    expect(removed).toMatchObject({ status: "REMOVED", change: "MISSING" });
    const link = await prisma.testCaseRequirement.findFirstOrThrow({ where: { testCaseId: testCase.id } });
    expect(link.requirementChangedAt).not.toBeNull();

    // Still in the IA, and its case still shown on it, to retire.
    const ia = await getIa(project.id);
    expect(ia.current?.items.find((item) => item.code === "1.2")?.changeType).toBe("Removed");
    const coverage = ia.coverage.find((entry) => entry.code === "1.2");
    expect(coverage).toMatchObject({ removed: true, testCases: [{ tcId: "TC-1" }] });
  });

  it("gives a new item a code no earlier item had", async () => {
    const { project, qa } = await setUp();
    // Drop 1.2 by hand, and apply.
    await startIaEdit(project.id, qa.id);
    await removeIaItem(project.id, "1.2");
    const ia = await getIa(project.id);
    await applyIaProposal(project.id, ia.proposal!.id, qa.id);

    await startIaEdit(project.id, qa.id);
    const edited = await addIaItem(project.id, { parentCode: "1", name: "Refunds" });
    expect(edited.items.map((item) => item.code)).toContain("1.3");
    expect(edited.items.map((item) => item.code)).not.toContain("1.2");
    expect(edited.changes).toEqual([{ code: "1.3", kind: "ADDED", before: null, fields: [] }]);

    await expect(addIaItem(project.id, { parentCode: "9", name: "Nowhere" })).rejects.toThrow(/no item 9/);
    const renamed = await updateIaItem(project.id, "1.1", { name: "History" });
    expect(renamed.changes.find((change) => change.code === "1.1")?.fields).toEqual(["name"]);
  });

  it("reorders items new in the proposal, and keeps the applied IA's Item IDs", async () => {
    const { project } = await createProject("Fresh");
    const qa = await createUser("QA");
    await createIaProposal(project.id, qa.id, { origin: "AI", items: FIRST });
    // Login, with its feature, before Payments.
    const moved = await moveIaItem(project.id, "2", { position: 0 });
    expect(moved.items.map((item) => `${item.code} ${item.name}`)).toEqual([
      "1 Login",
      "1.1 Sign in",
      "2 Payments",
      "2.1 Payment History",
      "2.2 Payment Details",
    ]);
    expect(moved.items.find((item) => item.code === "2.2")?.parentCode).toBe("2");
    const down = await moveIaItem(project.id, "2.1", { position: 5 });
    expect(down.items.filter((item) => item.parentCode === "2").map((item) => item.name)).toEqual([
      "Payment Details",
      "Payment History",
    ]);

    // Applied: its items keep their IDs, a new one cannot take theirs.
    const { project: applied, qa: owner } = await setUp();
    await startIaEdit(applied.id, owner.id);
    await expect(moveIaItem(applied.id, "2", { position: 0 })).rejects.toThrow(/Only items new in this proposal/);
    await addIaItem(applied.id, { parentCode: "1", name: "Refunds" });
    await addIaItem(applied.id, { parentCode: "1", name: "Disputes" });
    const fresh = await moveIaItem(applied.id, "1.4", { position: 2 });
    expect(fresh.items.filter((item) => item.parentCode === "1").map((item) => `${item.code} ${item.name}`)).toEqual([
      "1.1 Payment History",
      "1.2 Payment Details",
      "1.3 Disputes",
      "1.4 Refunds",
    ]);
    await expect(moveIaItem(applied.id, "1.3", { position: 0 })).rejects.toThrow(/Only items new in this proposal/);
  });

  it("keeps one proposal at a time, and a discarded one changes nothing", async () => {
    const { project, qa } = await setUp();
    const proposal = await createIaProposal(project.id, qa.id, { origin: "MANUAL", items: FIRST.slice(0, 2) });
    await expect(createIaProposal(project.id, qa.id, { origin: "AI", items: FIRST })).rejects.toThrow(/already a proposed IA/);

    await discardIaProposal(project.id, proposal.id);
    const ia = await getIa(project.id);
    expect(ia.proposal).toBeNull();
    expect(ia.current?.version).toBe(1);
    expect(ia.current?.items).toHaveLength(5);
  });

  it("refuses a proposal that leaves the IA as it is", async () => {
    const { project, qa } = await setUp();
    const same = await createIaProposal(project.id, qa.id, { origin: "MANUAL", items: FIRST });
    expect(same.changes).toEqual([]);
    await expect(applyIaProposal(project.id, same.id, qa.id)).rejects.toThrow(/Nothing to apply/);
  });
});

describe("the IA document", () => {
  it("cannot be uploaded over, read by the AI or deleted from the Documents tab", async () => {
    const { applied, qa } = await setUp();
    await expect(assertUploadedDoc(applied.docId)).rejects.toThrow(/on the IA page/);
    const user = { id: qa.id, name: qa.name, email: qa.email, username: null, image: null, role: "QA" as const, isActive: true };
    await expect(startExtraction(applied.docId, user)).rejects.toThrow(/on the IA page/);
  });
});

describe("the IA template", () => {
  it("round-trips: the exported sheet imports as a proposal with no changes", async () => {
    const { project, qa } = await setUp();
    const ia = await getIa(project.id);
    const zip = await JSZip.loadAsync(await readFile("public/templates/IA_Template.xlsx"));
    const path = "xl/worksheets/sheet1.xml";
    zip.file(path, fillIaRows(await zip.file(path)!.async("string"), ia.current!.items));
    const content = await zip.generateAsync({ type: "nodebuffer" });

    const proposal = await importIaWorkbook(project.id, qa.id, { fileName: "WeBill_IA_v1.xlsx", content });
    expect(proposal.origin).toBe("EXCEL");
    expect(proposal.changes).toEqual([]);
    expect(proposal.items).toEqual(ia.current!.items);
  });
});
