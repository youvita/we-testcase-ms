import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, resetDatabase } from "@/test/db";

import { createRequirementDoc, startRequirementReading } from "./requirement.service";

beforeEach(resetDatabase);

const TYPE = { code: "2.4.7.1", title: "Grace type", description: "The grace period of the loan product, chosen by the officer." };
const MONTHS = { code: "2.4.7.2", title: "Grace months", description: "The grace period of the loan product, entered by the officer." };

async function setup(first: { code: string; title: string; description: string }[]) {
  const { project, owner } = await createProject("Loans");
  const { id: docId } = await createRequirementDoc(project.id, owner.id, { title: "FRD", kind: "FRD", fileName: null, content: "Text" });
  await read(docId, [first]);
  return docId;
}

/** Reads a document in parts. */
async function read(docId: string, parts: { code: string; title: string; description: string }[][]) {
  const reading = await startRequirementReading(docId);
  let position = 0;
  for (const part of parts) {
    reading.expect(part.map((item) => item.code));
    for (const item of part) await reading.save(item, position++);
  }
  return reading.finish();
}

const rows = async (docId: string) =>
  (
    await prisma.requirement.findMany({
      where: { docId },
      orderBy: { code: "asc" },
      select: { code: true, title: true, change: true, possibleMatch: { select: { code: true } } },
    })
  ).map((row) => [row.code, row.title, row.change, row.possibleMatch?.code ?? null]);

describe("a new requirement that reads like an earlier one", () => {
  it("is not asked about while the earlier one is still in the document", async () => {
    const docId = await setup([MONTHS]);
    const tally = await read(docId, [[TYPE, MONTHS]]);
    expect(tally).toMatchObject({ added: 1, unchanged: 1, missing: 0, toConfirm: 0 });
    expect(await rows(docId)).toEqual([
      ["2.4.7.1", "Grace type", "ADDED", null],
      ["2.4.7.2", "Grace months", "UNCHANGED", null],
    ]);
  });

  it("is no longer asked about when a later part still has the earlier one", async () => {
    const docId = await setup([MONTHS]);
    const tally = await read(docId, [[TYPE], [MONTHS]]);
    expect(tally).toMatchObject({ added: 1, unchanged: 1, toConfirm: 0 });
    expect((await rows(docId)).map((row) => row[3])).toEqual([null, null]);
  });

  it("is still asked about when the earlier one is gone", async () => {
    const docId = await setup([MONTHS]);
    const tally = await read(docId, [[TYPE]]);
    expect(tally).toMatchObject({ added: 1, missing: 1, toConfirm: 1 });
    expect(await rows(docId)).toEqual([
      ["2.4.7.1", "Grace type", "ADDED", "2.4.7.2"],
      ["2.4.7.2", "Grace months", "MISSING", null],
    ]);
  });

  it("does not take the place of one with the same words that is still there", async () => {
    const filter = { title: "Searchable Branch filter", description: "Type to find a branch in the filter." };
    const docId = await setup([{ ...filter, code: "3.4.1" }]);
    const [before] = await prisma.requirement.findMany({ where: { docId }, select: { id: true } });
    await read(docId, [[{ ...filter, code: "3.3.1" }, { ...filter, code: "3.4.1" }]]);
    expect((await rows(docId)).map(([code, , change]) => [code, change])).toEqual([
      ["3.3.1", "ADDED"],
      ["3.4.1", "UNCHANGED"],
    ]);
    // Its row, and so its test cases, stay its own.
    expect(await prisma.requirement.findUniqueOrThrow({ where: { id: before!.id }, select: { code: true } })).toEqual({ code: "3.4.1" });
  });

  it("is the earlier one under a new code when only that is left with the same words", async () => {
    const filter = { title: "Searchable Branch filter", description: "Type to find a branch in the filter." };
    const docId = await setup([{ ...filter, code: "3.4.1" }]);
    await read(docId, [[{ ...filter, code: "3.3.1" }]]);
    expect(await rows(docId)).toEqual([["3.3.1", "Searchable Branch filter", "CHANGED", null]]);
  });
});
