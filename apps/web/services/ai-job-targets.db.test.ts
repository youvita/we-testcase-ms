import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, resetDatabase } from "@/test/db";

import { cancelJobsReadingDoc, listJobHistory, listJobs } from "./ai-job.service";

beforeEach(resetDatabase);

describe("listJobs targets", () => {
  it("says what each kind of job worked on", async () => {
    const { project, owner } = await createProject();
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "PRD", content: "x", charCount: 1 },
    });
    const base = { projectId: project.id, createdById: owner.id, status: "FAILED" as const };
    await prisma.aiJob.createMany({
      data: [
        { ...base, kind: "GENERATE_TEST_CASES", input: { requirementIds: ["r1", "r2"], depth: "essential" } },
        { ...base, kind: "EXTRACT_REQUIREMENTS", docId: doc.id, input: {} },
        { ...base, kind: "EXPLORE_APP", input: { environmentId: "env", paths: ["/login", "/home"] } },
        { ...base, kind: "WRITE_SCRIPT", input: { testCaseId: "tc" } },
      ],
    });

    const targets = Object.fromEntries(
      (await listJobs(project.id)).map((job) => [job.kind, job.targets]),
    );
    expect(targets).toEqual({
      GENERATE_TEST_CASES: ["r1", "r2"],
      EXTRACT_REQUIREMENTS: [doc.id],
      EXPLORE_APP: ["env:/login", "env:/home"],
      WRITE_SCRIPT: [],
    });
  });

  it("returns 10 by default and more when asked", async () => {
    const { project, owner } = await createProject();
    await prisma.aiJob.createMany({
      data: Array.from({ length: 12 }, () => ({
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES" as const,
        status: "SUCCEEDED" as const,
        input: { requirementIds: [] },
      })),
    });
    expect(await listJobs(project.id)).toHaveLength(10);
    expect(await listJobs(project.id, { limit: 50 })).toHaveLength(12);
  });
});

describe("listJobHistory", () => {
  it("filters, pages and tells which failures were fixed or cancelled", async () => {
    const { project, owner } = await createProject();
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));
    const base = { projectId: project.id, createdById: owner.id, kind: "GENERATE_TEST_CASES" as const };
    const failed = await prisma.aiJob.create({
      data: { ...base, status: "FAILED", error: "The bridge timed out", input: { requirementIds: ["r1"] }, createdAt: at(1) },
    });
    const stopped = await prisma.aiJob.create({
      data: { ...base, status: "FAILED", error: "Cancelled by Alice.", input: { requirementIds: ["r2"] }, createdAt: at(2) },
    });
    await prisma.aiJob.create({
      data: { ...base, status: "SUCCEEDED", summary: "Drafted 3 test cases", input: { requirementIds: ["r1"] }, createdAt: at(3) },
    });
    await prisma.aiJob.create({
      data: { ...base, kind: "DRAFT_IA", status: "SUCCEEDED", summary: "IA drafted", input: {}, createdAt: at(4) },
    });
    // Not a Requirements page job: left out.
    await prisma.aiJob.create({ data: { ...base, kind: "WRITE_SCRIPT", status: "SUCCEEDED", input: {}, createdAt: at(5) } });

    const kinds = ["GENERATE_TEST_CASES", "DRAFT_IA"] as const;
    const all = await listJobHistory(project.id, [...kinds], { page: 1, pageSize: 2 });
    expect(all).toMatchObject({ total: 4, totalPages: 2, page: 1, kinds: ["GENERATE_TEST_CASES", "DRAFT_IA"] });
    expect(all.people).toEqual([{ id: owner.id, name: owner.name }]);

    const second = await listJobHistory(project.id, [...kinds], { page: 2, pageSize: 2 });
    expect(second.jobs.map((job) => job.id)).toEqual([stopped.id, failed.id]);
    expect(second.fixedIds).toEqual([failed.id]);
    expect(second.supersededIds).toEqual([failed.id]);

    const cancelled = await listJobHistory(project.id, [...kinds], { status: "CANCELLED", page: 1, pageSize: 25 });
    expect(cancelled.jobs.map((job) => job.id)).toEqual([stopped.id]);
    const failures = await listJobHistory(project.id, [...kinds], { status: "FAILED", page: 1, pageSize: 25 });
    expect(failures.jobs.map((job) => job.id)).toEqual([failed.id]);
    const searched = await listJobHistory(project.id, [...kinds], { q: "timed OUT", page: 1, pageSize: 25 });
    expect(searched.jobs.map((job) => job.id)).toEqual([failed.id]);
    // A page past the end shows the last one.
    expect((await listJobHistory(project.id, [...kinds], { kind: "DRAFT_IA", page: 9, pageSize: 25 })).page).toBe(1);
  });
});

describe("cancelJobsReadingDoc", () => {
  it("cancels the waiting IA drafts and extractions that read the document, and nothing else", async () => {
    const { project, owner } = await createProject();
    const doc = (title: string) =>
      prisma.requirementDoc.create({
        data: { projectId: project.id, createdById: owner.id, title, content: "x", charCount: 1 },
      });
    const [frd, other] = await Promise.all([doc("FRD"), doc("Other")]);
    const base = { projectId: project.id, createdById: owner.id, status: "QUEUED" as const };
    const [draft, extract, unrelated, done] = await Promise.all([
      prisma.aiJob.create({ data: { ...base, kind: "DRAFT_IA", input: { docIds: [other.id, frd.id] } } }),
      prisma.aiJob.create({ data: { ...base, kind: "EXTRACT_REQUIREMENTS", docId: frd.id, input: {} } }),
      prisma.aiJob.create({ data: { ...base, kind: "DRAFT_IA", input: { docIds: [other.id] } } }),
      prisma.aiJob.create({ data: { ...base, status: "SUCCEEDED", kind: "DRAFT_IA", input: { docIds: [frd.id] } } }),
    ]);

    expect(await cancelJobsReadingDoc(frd.id, "Ann")).toBe(2);

    const status = async (id: string) =>
      prisma.aiJob.findUniqueOrThrow({ where: { id }, select: { status: true, error: true } });
    expect(await status(draft.id)).toEqual({ status: "FAILED", error: "Cancelled by Ann." });
    expect(await status(extract.id)).toEqual({ status: "FAILED", error: "Cancelled by Ann." });
    expect((await status(unrelated.id)).status).toBe("QUEUED");
    expect((await status(done.id)).status).toBe("SUCCEEDED");
  });
});
