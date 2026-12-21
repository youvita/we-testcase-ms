import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { getIaLinkState, saveIaLinks, startIaLinking } from "./ai-ia-links.service";
import { planIaOrganize } from "./case-organize.service";

vi.mock("./claude-connection.service", () => ({
  requireClaudeToken: async () => "test-token",
}));

const prompts: string[] = [];
const replies: unknown[] = [];
vi.mock("@/lib/claude", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/claude")>()),
  askClaude: async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    return JSON.stringify(replies.shift() ?? { links: [] });
  },
}));

beforeEach(async () => {
  await resetDatabase();
  prompts.length = 0;
  replies.length = 0;
});

const item = (code: string, level: string, name: string) => ({
  code,
  parentCode: code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null,
  level,
  name,
});

/** A project whose cases verify an FRD's requirements, then an IA applied after them. */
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
  const frd = await prisma.requirementDoc.create({
    data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "FRD", content: "x", charCount: 1 },
  });
  const frdReq = await prisma.requirement.create({
    data: { docId: frd.id, projectId: project.id, code: "FR-1", title: "OTP expires after 5 minutes" },
  });
  const expiry = await createTestCase(project.id, module.id, "TC-1", "OTP expires");
  const login = await createTestCase(project.id, module.id, "TC-2", "Login with password");
  const other = await createTestCase(project.id, module.id, "TC-3", "Print a report");
  await prisma.testCaseRequirement.create({ data: { testCaseId: expiry.id, requirementId: frdReq.id } });
  // A result, so it is plain linking leaves it alone.
  await prisma.testCase.update({ where: { id: expiry.id }, data: { status: "PASSED" } });

  await prisma.iaVersion.create({
    data: {
      projectId: project.id,
      createdById: owner.id,
      origin: "MANUAL",
      status: "APPLIED",
      version: 1,
      items: [
        item("1", "MODULE", "Authentication"),
        item("1.1", "FEATURE", "Login 2FA"),
        item("1.1.2", "SUB_FEATURE", "OTP expiry"),
        item("1.2", "FEATURE", "Password login"),
      ],
    },
  });
  const ia = await prisma.requirementDoc.create({
    data: { projectId: project.id, createdById: owner.id, kind: "FRD", title: "IA", content: "x", charCount: 1, iaManaged: true },
  });
  const req = async (code: string) =>
    (await prisma.requirement.create({ data: { docId: ia.id, projectId: project.id, code, title: code } })).id;
  return {
    project,
    module,
    user,
    frdReq,
    cases: { expiry, login, other },
    reqs: { r11: await req("1.1"), r112: await req("1.1.2"), r12: await req("1.2") },
  };
}

async function finished(jobId: string) {
  return vi.waitFor(
    async () => {
      const row = await prisma.aiJob.findUniqueOrThrow({ where: { id: jobId } });
      if (row.status === "RUNNING" || row.status === "QUEUED") throw new Error("still going");
      return row;
    },
    { timeout: 5000, interval: 50 },
  );
}

describe("linking test cases made before the IA", () => {
  it("matches cases to IA items for review, and saving only adds the links", async () => {
    const { project, user, frdReq, cases, reqs } = await setup();

    replies.push({
      links: [
        { tcId: "TC-1", code: "1.1.2", reason: "Tests the OTP expiry" },
        { tcId: "TC-2", code: "9.9", reason: "Not an IA item" },
        { tcId: "TC-3", code: null, reason: "Not in the IA" },
        { tcId: "TC-404", code: "1.2", reason: "Not one of the cases" },
      ],
    });
    const job = await startIaLinking(project.id, user, {});
    expect((await finished(job.id)).status).toBe("SUCCEEDED");
    expect(prompts[0]).toContain("1.1.2 | OTP expiry (in Authentication › 1.1 Login 2FA)");
    expect(prompts[0]).toContain("verifies: FR-1 OTP expires after 5 minutes");

    const state = await getIaLinkState(project.id);
    expect(state.unlinked).toBe(3);
    expect(state.matches).toEqual([
      expect.objectContaining({
        testCaseId: cases.expiry.id,
        requirementId: reqs.r112,
        item: "1.1.2 OTP expiry",
        path: "Authentication › 1.1 Login 2FA",
        reason: "Tests the OTP expiry",
      }),
    ]);
    expect(state.unmatched.map((testCase) => testCase.tcId)).toEqual(["TC-2", "TC-3"]);

    expect(await saveIaLinks(project.id, { links: [{ testCaseId: cases.expiry.id, requirementId: reqs.r112 }] })).toEqual({
      linked: 1,
    });
    const after = await prisma.testCase.findUniqueOrThrow({
      where: { id: cases.expiry.id },
      select: { status: true, moduleId: true, requirements: { select: { requirementId: true, requirementChangedAt: true } } },
    });
    // Its old link stays, unflagged, and so do its result and module.
    expect(after.status).toBe("PASSED");
    expect(after.moduleId).toBe(cases.expiry.moduleId);
    expect(after.requirements.map((link) => link.requirementId).sort()).toEqual([frdReq.id, reqs.r112].sort());
    expect(after.requirements.every((link) => link.requirementChangedAt === null)).toBe(true);

    // Saved matches leave the review, and Organize by IA now sees the case.
    const again = await getIaLinkState(project.id);
    expect(again.unlinked).toBe(2);
    expect(again.matches).toEqual([]);
    expect((await planIaOrganize(project.id)).moves.map((move) => move.tcId)).toEqual(["TC-1"]);

    // The next run asks only about the cases still unlinked.
    await finished((await startIaLinking(project.id, user, {})).id);
    expect(prompts[1]).not.toContain("TC-1 |");
    expect(prompts[1]).toContain("TC-2 |");
  });

  it("refuses links to anything but the project's IA items in force", async () => {
    const { project, frdReq, cases, reqs } = await setup();
    await expect(
      saveIaLinks(project.id, { links: [{ testCaseId: cases.login.id, requirementId: frdReq.id }] }),
    ).rejects.toThrow(/no longer in the IA/);

    await prisma.requirement.update({ where: { id: reqs.r12 }, data: { status: "REMOVED" } });
    await expect(
      saveIaLinks(project.id, { links: [{ testCaseId: cases.login.id, requirementId: reqs.r12 }] }),
    ).rejects.toThrow(/no longer in the IA/);

    const elsewhere = await createProject("Other");
    const stranger = await createTestCase(elsewhere.project.id, elsewhere.module.id, "TC-1");
    await expect(
      saveIaLinks(project.id, { links: [{ testCaseId: stranger.id, requirementId: reqs.r11 }] }),
    ).rejects.toThrow(/no longer in this project/);
  });

  it("does not start without an IA, or with nothing left to link", async () => {
    const { project, module, owner } = await createProject();
    const user: SessionUser = { id: owner.id, name: owner.name, email: owner.email, username: null, image: null, role: "QA", isActive: true };
    await createTestCase(project.id, module.id, "TC-1");
    await expect(startIaLinking(project.id, user, {})).rejects.toThrow(/no IA yet/);

    const ready = await setup();
    await saveIaLinks(ready.project.id, {
      links: [
        { testCaseId: ready.cases.expiry.id, requirementId: ready.reqs.r112 },
        { testCaseId: ready.cases.login.id, requirementId: ready.reqs.r12 },
        { testCaseId: ready.cases.other.id, requirementId: ready.reqs.r11 },
      ],
    });
    await expect(startIaLinking(ready.project.id, ready.user, {})).rejects.toThrow(/already verifies an IA item/);
  });
});
