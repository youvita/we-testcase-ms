import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, resetDatabase } from "@/test/db";
import { API_SPEC_MARKER } from "@/utils/openapi-markdown";

import type { SessionUser } from "@/lib/session";

import { resumeJobs } from "./ai-job.service";
import { startExtraction } from "./ai-requirements.service";

vi.mock("./claude-connection.service", () => ({
  requireClaudeToken: async () => "test-token",
}));

/** Every prompt sent, and a reply drafting one case per requirement in it. */
const prompts: string[] = [];
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    const codes = [...prompt.matchAll(/\b(REQ-\d+)\b/g)].map((m) => m[1]);
    const testCases = [...new Set(codes)].map((code) => ({
      requirementCodes: [code],
      module: "Login",
      title: `Check ${code}`,
      steps: ["Do it"],
      expectedResult: "It works",
    }));
    return JSON.stringify({ testCases });
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
});

describe("drafting test cases after a restart", () => {
  it("carries on after the last batch it saved", async () => {
    const { project, owner } = await createProject();
    const doc = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, title: "PRD", content: "x", charCount: 1 },
    });
    // Two batches at "thorough" depth (three requirements each).
    const requirements: { id: string }[] = [];
    for (let n = 1; n <= 6; n += 1) {
      requirements.push(
        await prisma.requirement.create({
          data: { docId: doc.id, projectId: project.id, code: `REQ-${n}`, title: `Requirement ${n}`, position: n },
        }),
      );
    }
    // Interrupted after saving the first batch's drafts.
    const job = await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        status: "RUNNING",
        attempts: 1,
        progressDone: 1,
        progressTotal: 2,
        input: { requirementIds: requirements.map((r) => r.id), platform: "WEB", depth: "thorough" },
      },
    });
    await prisma.testCaseDraft.createMany({
      data: [1, 2, 3].map((n) => ({
        projectId: project.id,
        jobId: job.id,
        moduleName: "Login",
        title: `Check REQ-${n}`,
        platform: "WEB" as const,
        requirementIds: [requirements[n - 1]!.id],
      })),
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(
      async () => {
        const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: job.id } });
        if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      },
      { timeout: 5_000, interval: 20 },
    );

    const after = await prisma.aiJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ status: "SUCCEEDED", progressDone: 2, attempts: 2 });
    // Only the second batch went to the AI, and nothing was drafted twice.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("REQ-4");
    expect(prompts[0]).not.toContain("REQ-1");
    const titles = (await prisma.testCaseDraft.findMany({ where: { jobId: job.id } })).map((d) => d.title);
    expect(titles.sort()).toEqual(["Check REQ-1", "Check REQ-2", "Check REQ-3", "Check REQ-4", "Check REQ-5", "Check REQ-6"]);
    expect(after.summary).toMatch(/^Drafted 6 test cases/);
  });
});

describe("drafting again", () => {
  it("tells Claude about drafts still waiting for review, not rejected or other requirements' ones", async () => {
    const { project, owner } = await createProject();
    const frd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "FRD", content: "x", charCount: 1 },
    });
    const req = await prisma.requirement.create({
      data: { docId: frd.id, projectId: project.id, code: "REQ-1", title: "Refunds need approval" },
    });
    const other = await prisma.requirement.create({
      data: { docId: frd.id, projectId: project.id, code: "REQ-2", title: "Something else" },
    });
    const draft = (title: string, requirementIds: string[], status: "PENDING" | "REJECTED" = "PENDING") =>
      prisma.testCaseDraft.create({
        data: { projectId: project.id, moduleName: "Billing", title, requirementIds, status },
      });
    await draft("Manager approves a refund", [req.id]);
    await draft("Clerk's refund is rejected without approval", [req.id], "REJECTED");
    await draft("Unrelated waiting draft", [other.id]);
    const job = await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        input: { requirementIds: [req.id], platform: "WEB", depth: "essential" },
      },
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(
      async () => {
        const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: job.id } });
        if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      },
      { timeout: 5_000, interval: 20 },
    );

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Already covered by (do not duplicate)");
    expect(prompts[0]).toContain("- Manager approves a refund (draft waiting for review)");
    expect(prompts[0]).not.toContain("Clerk's refund is rejected");
    expect(prompts[0]).not.toContain("Unrelated waiting draft");
  });
});

describe("a PRD", () => {
  it("is product background in every drafting prompt, and only its own project's", async () => {
    const { project, owner } = await createProject();
    const other = await createProject("Other");
    const doc = (projectId: string, kind: "PRD" | "FRD", title: string, content: string) =>
      prisma.requirementDoc.create({
        data: { projectId, createdById: owner.id, kind, title, content, charCount: content.length },
      });
    await doc(project.id, "PRD", "Billing PRD", "Clerks bill customers monthly; managers approve refunds.");
    await doc(other.project.id, "PRD", "Other PRD", "Something else entirely.");
    const frd = await doc(project.id, "FRD", "FRD", "x");
    const req = await prisma.requirement.create({
      data: { docId: frd.id, projectId: project.id, code: "REQ-1", title: "Refunds need approval" },
    });
    const job = await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        input: { requirementIds: [req.id], platform: "WEB", depth: "essential" },
      },
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(
      async () => {
        const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: job.id } });
        if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      },
      { timeout: 5_000, interval: 20 },
    );

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Product background, from the PRD");
    expect(prompts[0]).toContain("managers approve refunds");
    expect(prompts[0]).not.toContain("Something else entirely");
    expect(await prisma.testCaseDraft.count({ where: { jobId: job.id } })).toBe(1);
  });

  it("is not read into requirements", async () => {
    const { project, owner } = await createProject();
    const prd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "PRD", title: "PRD", content: "x", charCount: 1 },
    });
    await expect(startExtraction(prd.id, owner as unknown as SessionUser)).rejects.toThrow(/product background/);
  });
});

describe("a requirement's own document", () => {
  it("is background when drafting its cases, but not an API spec or a document outside the batch", async () => {
    const { project, owner } = await createProject();
    const doc = (kind: "PRD" | "FRD" | "OTHER", title: string, content: string) =>
      prisma.requirementDoc.create({
        data: { projectId: project.id, createdById: owner.id, kind, title, content, charCount: content.length },
      });
    const ia = await doc(
      "FRD",
      "2FA IA",
      "Release Objective / Summary Add 2FA so a stolen password alone cannot open a billing account.\n\nRow 11:\n- Name *: 2FA Login",
    );
    const spec = await doc("OTHER", "Auth API", `${API_SPEC_MARKER}\n\n### POST /auth/otp\nIdentifier: POST /auth/otp`);
    await doc("FRD", "Reports FRD", "Monthly revenue report for finance.");
    const fromIa = await prisma.requirement.create({
      data: { docId: ia.id, projectId: project.id, code: "REQ-1", title: "User verifies an OTP after the password" },
    });
    const fromSpec = await prisma.requirement.create({
      data: { docId: spec.id, projectId: project.id, code: "REQ-2", title: "POST /auth/otp checks the code" },
    });
    const job = await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        input: { requirementIds: [fromIa.id, fromSpec.id], platform: "WEB", depth: "essential" },
      },
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(
      async () => {
        const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: job.id } });
        if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      },
      { timeout: 5_000, interval: 20 },
    );

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("The document these requirements come from");
    expect(prompts[0]).toContain("a stolen password alone cannot open a billing account");
    // The API spec's requirement already names its endpoint; the spec itself is not repeated.
    expect(prompts[0]).not.toContain(API_SPEC_MARKER);
    expect(prompts[0]).not.toContain("Monthly revenue report");
    // No PRD in the project: no product background block.
    expect(prompts[0]).not.toContain("Product background, from the PRD");
  });

  it("is left out when it is a PRD", async () => {
    const { project, owner } = await createProject();
    const prd = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "PRD", title: "PRD", content: "Merchants reconcile monthly.", charCount: 28 },
    });
    const req = await prisma.requirement.create({
      data: { docId: prd.id, projectId: project.id, code: "REQ-1", title: "Something" },
    });
    await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        input: { requirementIds: [req.id], platform: "WEB", depth: "essential" },
      },
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 5_000, interval: 20 });
    // Already there as product background; not a second time as the source.
    expect(prompts[0]).not.toContain("The document these requirements come from");
    expect(prompts[0]!.match(/Merchants reconcile monthly/g)).toHaveLength(1);
  });
});

describe("the module a draft goes under", () => {
  it("is the one the requirement's section names, over the model's pick", async () => {
    const { project, owner } = await createProject();
    const ia = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "IA", content: "x", charCount: 1 },
    });
    const named = await prisma.requirement.create({
      data: { docId: ia.id, projectId: project.id, code: "REQ-1", title: "Verify OTP", section: "Module 1: Login & Security" },
    });
    const plain = await prisma.requirement.create({
      data: { docId: ia.id, projectId: project.id, code: "REQ-2", title: "Bill list", section: "3.2 Billing" },
    });
    await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        input: { requirementIds: [named.id, plain.id], platform: "WEB", depth: "essential" },
      },
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(
      async () => {
        if ((await prisma.testCaseDraft.count()) < 2) throw new Error("still going");
      },
      { timeout: 5_000, interval: 20 },
    );

    const drafts = await prisma.testCaseDraft.findMany({ orderBy: { title: "asc" } });
    // The mock model always answers "Login".
    expect(drafts.map((d) => [d.title, d.moduleName])).toEqual([
      ["Check REQ-1", "Login & Security"],
      ["Check REQ-2", "Login"],
    ]);
  });
});

describe("a draft for an IA requirement", () => {
  it("goes in its IA feature's folder and sub-feature's sub-folder", async () => {
    const { project, owner } = await createProject();
    // The mock model only answers codes like REQ-1, so the IA uses them.
    await prisma.iaVersion.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        origin: "MANUAL",
        status: "APPLIED",
        version: 1,
        items: [
          { code: "M", parentCode: null, level: "MODULE", name: "Login 2FA (OTP)" },
          { code: "REQ-1", parentCode: "M", level: "FEATURE", name: "Common OTP rules" },
          { code: "REQ-2", parentCode: "REQ-1", level: "SUB_FEATURE", name: "OTP expiry" },
        ],
      },
    });
    const ia = await prisma.requirementDoc.create({
      data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "IA", content: "x", charCount: 1, iaManaged: true },
    });
    const req = await prisma.requirement.create({
      data: { docId: ia.id, projectId: project.id, code: "REQ-2", title: "OTP expiry", section: "Module M: Login 2FA (OTP)" },
    });
    await prisma.aiJob.create({
      data: {
        projectId: project.id,
        createdById: owner.id,
        kind: "GENERATE_TEST_CASES",
        input: { requirementIds: [req.id], platform: "WEB", depth: "essential" },
      },
    });

    (globalThis as { __aiJobs?: { resumed?: Promise<void> } }).__aiJobs!.resumed = undefined;
    await resumeJobs();
    await vi.waitFor(
      async () => {
        if ((await prisma.testCaseDraft.count()) < 1) throw new Error("still going");
      },
      { timeout: 5_000, interval: 20 },
    );

    const [draft] = await prisma.testCaseDraft.findMany();
    expect([draft!.moduleName, draft!.subModule]).toEqual(["REQ-1 Common OTP rules", "REQ-2 OTP expiry"]);
  });
});
