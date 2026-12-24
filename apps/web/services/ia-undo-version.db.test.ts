import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";
import type { RawIaItem } from "@/utils/ia-tree";

import {
  addIaItem,
  applyIaProposal,
  createIaProposal,
  discardIaProposal,
  getIa,
  iaUndoEffect,
  proposeIaGoBack,
  startIaEdit,
  undoDocVersion,
} from "./ia.service";
import { addRequirementDocVersion, iaSourceVersions, undoLatestDocVersion } from "./requirement.service";

beforeEach(resetDatabase);

const LOAN: RawIaItem[] = [
  { level: "MODULE", code: "1", name: "Loan Detail" },
  { level: "FEATURE", code: "1.1", name: "Loan Suggestion", steps: "1. Open it" },
  { level: "FEATURE", code: "1.2", name: "Schedule", steps: "1. Open it" },
];
/** Adds Reports, drops Schedule. */
const WITH_REPORTS: RawIaItem[] = [
  ...LOAN.slice(0, 2),
  { level: "MODULE", code: "2", name: "Reports" },
  { level: "FEATURE", code: "2.1", name: "Branch filter", steps: "1. Type" },
];

/** IA v1 from the document's v1, then the wrong file as v2 and IA v2 from it. */
async function seed(otherDocs: { docId: string; title: string; version: number }[] = []) {
  const { project, module, owner } = await createProject("Loans");
  const doc = await prisma.requirementDoc.create({
    data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "FRD", content: "v1", charCount: 2 },
  });
  const from = (version: number) => ({ docId: doc.id, title: "FRD", version });
  const apply = async (items: RawIaItem[], sources: { docId: string; title: string; version: number }[]) => {
    const proposal = await createIaProposal(project.id, owner.id, { origin: "AI", items, sources });
    return applyIaProposal(project.id, proposal.id, owner.id);
  };
  const { docId: iaDocId } = await apply(LOAN, [from(1)]);
  const schedule = await prisma.requirement.findFirstOrThrow({ where: { docId: iaDocId, code: "1.2" } });
  const testCase = await createTestCase(project.id, module.id, "TC-1");
  await prisma.testCaseRequirement.create({ data: { testCaseId: testCase.id, requirementId: schedule.id } });
  await addRequirementDocVersion(doc.id, owner.id, { fileName: null, content: "v2" });
  await apply(WITH_REPORTS, [from(2), ...otherDocs]);
  return { project, owner, doc, iaDocId, from, apply, schedule };
}

const codes = async (projectId: string) => (await getIa(projectId)).current!.items.map((item) => item.code);

describe("undoing a document version the IA was generated from", () => {
  it("proposes the IA from before it, and its requirements follow once applied", async () => {
    const { project, owner, doc, iaDocId, schedule } = await seed();
    expect(await iaUndoEffect(doc.id)).toEqual({ usesIt: true, goBackTo: 1, reason: null, waiting: null });
    expect(await undoDocVersion(doc.id, owner.id)).toEqual({ version: 1, iaGoesBackTo: 1 });

    // Nothing changes until it is applied.
    expect(await codes(project.id)).toEqual(["1", "1.1", "2", "2.1"]);
    const { proposal, outdatedSources } = await getIa(project.id);
    expect(outdatedSources).toMatchObject([{ usedVersion: 2, currentVersion: 1, undone: true }]);
    expect(proposal!.changes.map((change) => [change.code, change.kind]).sort()).toEqual([
      ["1.2", "ADDED"],
      ["2", "REMOVED"],
      ["2.1", "REMOVED"],
    ]);

    await applyIaProposal(project.id, proposal!.id, owner.id);
    expect(await codes(project.id)).toEqual(["1", "1.1", "1.2"]);
    const rows = await prisma.requirement.findMany({
      where: { docId: iaDocId },
      select: { id: true, code: true, status: true, testCases: { select: { testCaseId: true } } },
      orderBy: { code: "asc" },
    });
    expect(rows.map((row) => [row.code, row.status])).toEqual([
      ["1.1", "ACTIVE"],
      ["1.2", "ACTIVE"],
      ["2.1", "REMOVED"],
    ]);
    // The item that came back is the same requirement, its test case still linked.
    expect(rows[1]).toMatchObject({ id: schedule.id });
    expect(rows[1]!.testCases).toHaveLength(1);
    // And the IA is up to date again.
    expect(await getIa(project.id)).toMatchObject({ outdatedSources: [], goBackTo: null });
  });

  it("does not take the next upload, which gets the same number, for the undone one", async () => {
    const { project, owner, doc } = await seed();
    await undoDocVersion(doc.id, owner.id);
    await discardIaProposal(project.id, (await getIa(project.id)).proposal!.id);
    await addRequirementDocVersion(doc.id, owner.id, { fileName: null, content: "v2, corrected" });
    expect([...(await iaSourceVersions(project.id)).get(doc.id)!]).toEqual([1]);
    const ia = await getIa(project.id);
    expect(ia.outdatedSources).toMatchObject([{ usedVersion: 2, currentVersion: 2, undone: true }]);
    // Discarded, it can still be proposed again from the page.
    expect(ia.goBackTo).toBe(1);
    expect((await proposeIaGoBack(project.id, owner.id)).summary).toBe("Back to IA version 1");
  });

  it("offers it for a version undone before undoing was marked", async () => {
    const { project, owner, doc, from } = await seed();
    await undoLatestDocVersion(doc.id);
    await prisma.iaVersion.updateMany({ where: { projectId: project.id, version: 2 }, data: { sources: [from(2)] } });
    expect(await getIa(project.id)).toMatchObject({ goBackTo: 1, outdatedSources: [{ undone: true }] });
    expect((await proposeIaGoBack(project.id, owner.id)).items.map((item) => item.code)).toEqual(["1", "1.1", "1.2"]);
  });

  it("only warns when the IA was edited since", async () => {
    const { project, owner, doc } = await seed();
    const edit = await startIaEdit(project.id, owner.id);
    await addIaItem(project.id, { level: "MODULE", parentCode: null, name: "Settings" } as Parameters<typeof addIaItem>[1]);
    await applyIaProposal(project.id, edit.id, owner.id);
    expect(await iaUndoEffect(doc.id)).toMatchObject({ usesIt: true, goBackTo: null, reason: "EDITED" });
    expect(await undoDocVersion(doc.id, owner.id)).toEqual({ version: 1, iaGoesBackTo: null });
    expect(await getIa(project.id)).toMatchObject({ proposal: null, goBackTo: null, outdatedSources: [{ undone: true }] });
    await expect(proposeIaGoBack(project.id, owner.id)).rejects.toThrow(/no earlier IA/);
  });

  it("only warns when another document went in with it", async () => {
    const { doc } = await seed([{ docId: "other", title: "Other", version: 1 }]);
    expect(await iaUndoEffect(doc.id)).toMatchObject({ goBackTo: null, reason: "OTHER_DOCS" });
  });

  it("leaves a waiting proposal alone, and says it was drafted from the version", async () => {
    const { project, owner, doc, from } = await seed();
    const waiting = await createIaProposal(project.id, owner.id, { origin: "AI", items: LOAN, sources: [from(2)] });
    expect(await iaUndoEffect(doc.id)).toMatchObject({ goBackTo: 1, waiting: "SAME" });
    expect(await undoDocVersion(doc.id, owner.id)).toEqual({ version: 1, iaGoesBackTo: null });
    expect((await getIa(project.id)).proposal).toMatchObject({ id: waiting.id, sources: [{ undone: true }] });
  });

  it("does nothing to an IA generated from another version", async () => {
    const { project, owner, doc } = await seed();
    await addRequirementDocVersion(doc.id, owner.id, { fileName: null, content: "v3" });
    expect(await iaUndoEffect(doc.id)).toEqual({ usesIt: false, goBackTo: null, reason: null, waiting: null });
    expect(await undoDocVersion(doc.id, owner.id)).toEqual({ version: 2, iaGoesBackTo: null });
    expect(await getIa(project.id)).toMatchObject({ proposal: null, outdatedSources: [] });
  });

  it("waits for an IA being drafted", async () => {
    const { project, owner, doc } = await seed();
    await prisma.aiJob.create({ data: { projectId: project.id, createdById: owner.id, kind: "DRAFT_IA", status: "RUNNING", input: {} } });
    await expect(undoDocVersion(doc.id, owner.id)).rejects.toThrow(/being drafted/);
  });
});
