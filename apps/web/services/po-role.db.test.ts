import { beforeEach, describe, expect, it } from "vitest";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { assertCommentAccess, assertProjectAccess } from "@/lib/project-access";
import type { SessionUser } from "@/lib/session";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { askPoQuestion, replyToPoQuestion } from "./clarification.service";
import { postComment } from "./comment.service";
import { listProjectPos } from "./product-owner.service";
import { listProductOwnerCandidates } from "./project.service";
import { countPendingApprovals, createUser as adminCreatesUser, declineSignUp, updateUser } from "./user.service";

const as = (user: { id: string; role: string }) => user as unknown as SessionUser;
const ids = (people: { id: string }[]) => people.map((person) => person.id).sort();
const join = (projectId: string, userId: string) => prisma.projectMember.create({ data: { projectId, userId } });

beforeEach(resetDatabase);

describe("the PO role", () => {
  it("opens only the projects a PO is on, and answers only there", async () => {
    const { project, module, owner } = await createProject();
    const [po, outsider] = [await createUser("PO"), await createUser("PO")];
    await join(project.id, po.id);
    const testCase = await createTestCase(project.id, module.id, "TC-1");
    const question = await postComment(testCase.id, { id: owner.id, role: "QA" }, { body: "Limit?", question: true });

    await expect(assertProjectAccess(project.id, as(po))).resolves.toBeUndefined();
    await expect(assertProjectAccess(project.id, as(outsider))).rejects.toThrow("Project not found");
    await expect(assertCommentAccess(question.id, as(outsider))).rejects.toThrow("Comment not found");

    const answer = await postComment(testCase.id, { id: po.id, role: "PO" }, { body: "One.", replyToId: question.id });
    expect(answer.kind).toBe("ANSWER");
  });

  it("sends questions to the project's POs, and to admins only while there is none", async () => {
    const { project, owner } = await createProject();
    const admin = await createUser("ADMIN");
    const [po, elsewhere] = [await createUser("PO"), await createUser("PO")];
    expect(ids(await listProjectPos(project.id))).toEqual([admin.id]);

    await join(project.id, po.id);
    expect(ids(await listProjectPos(project.id))).toEqual([po.id]);
    // The only PO asks: the admin stands in.
    expect(ids(await listProjectPos(project.id, po.id))).toEqual([admin.id]);

    const doc = await prisma.requirementDoc.create({
      data: { title: "PRD", kind: "PRD", fileName: "prd.md", content: "x", charCount: 1, projectId: project.id, createdById: owner.id },
    });
    const requirement = await prisma.requirement.create({
      data: { projectId: project.id, docId: doc.id, code: "F1-01", title: "Limit", description: "A limit" },
    });
    const ask = { requirementId: requirement.id, body: "Which limit?" };
    await expect(askPoQuestion(project.id, owner, { ...ask, toUserId: elsewhere.id })).rejects.toThrow("pick one");
    const asked = await askPoQuestion(project.id, owner, ask);
    expect((await prisma.notification.findMany({ where: { questionId: asked.id } })).map((n) => n.recipientId)).toEqual([po.id]);
    expect((await replyToPoQuestion(asked.id, { id: po.id, role: "PO" }, "Daily.")).status).toBe("answered");
  });

  it("can be a project's product owner, as an admin can; QA cannot", async () => {
    const [admin, po] = [await createUser("ADMIN"), await createUser("PO")];
    await createUser("QA");
    expect(ids(await listProductOwnerCandidates())).toEqual([admin.id, po.id].sort());
  });
});

describe("sign-up approval", () => {
  const account = { name: "New Person", email: "new@example.test", username: "newbie", password: "Password123!" };
  const signIn = () => auth.api.signInEmail({ body: { email: account.email, password: account.password } });
  const signInByUsername = () =>
    auth.api.signInUsername({ body: { username: account.username, password: account.password } });

  it("keeps a sign-up out until an admin approves it with a role", async () => {
    const admin = await createUser("ADMIN");
    await auth.api.signUpEmail({ body: account });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: account.email } });
    expect(user).toMatchObject({ isActive: false, pendingApproval: true });
    expect(await prisma.session.count()).toBe(0);
    expect(await countPendingApprovals()).toBe(1);
    await expect(signIn()).rejects.toThrow("waiting for an administrator");
    await expect(signInByUsername()).rejects.toThrow("waiting for an administrator");

    await updateUser(user.id, { role: "PO", isActive: true }, admin.id);
    expect(await countPendingApprovals()).toBe(0);
    expect((await signIn()).user.id).toBe(user.id);

    await updateUser(user.id, { isActive: false }, admin.id);
    expect(await countPendingApprovals()).toBe(0);
    await expect(signIn()).rejects.toThrow("disabled");
  });

  it("tells a declined person so, and lets an admin change their mind", async () => {
    const admin = await createUser("ADMIN");
    await auth.api.signUpEmail({ body: account });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: account.email } });

    await declineSignUp(user.id);
    expect(await countPendingApprovals()).toBe(0);
    await expect(signIn()).rejects.toThrow("sign-up request was declined");
    await expect(signInByUsername()).rejects.toThrow("sign-up request was declined");
    // A wrong password still says nothing about the account.
    await expect(
      auth.api.signInEmail({ body: { email: account.email, password: "not-the-password" } }),
    ).rejects.toThrow("Invalid email or password");
    await expect(declineSignUp(admin.id)).rejects.toThrow("no longer waiting");

    await updateUser(user.id, { isActive: true }, admin.id);
    expect((await signIn()).user.id).toBe(user.id);
    await updateUser(user.id, { isActive: false }, admin.id);
    await expect(signIn()).rejects.toThrow("disabled");
  });

  it("ignores a sign-up that tries to approve itself", async () => {
    await auth.api
      .signUpEmail({ body: { ...account, role: "ADMIN", isActive: true, pendingApproval: false } as typeof account })
      .catch(() => {});
    const user = await prisma.user.findUnique({ where: { email: account.email } });
    if (user) expect(user).toMatchObject({ role: "QA", isActive: false, pendingApproval: true });
  });

  it("lets in someone an admin adds, at once", async () => {
    await adminCreatesUser({ ...account, role: "QA" });
    expect((await signIn()).user.email).toBe(account.email);
  });
});
