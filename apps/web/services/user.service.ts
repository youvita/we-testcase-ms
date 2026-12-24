import { auth } from "@/lib/auth";
import { shownUsername } from "@/utils/username";
import { prisma } from "@/lib/prisma";
import { badRequest, conflict, notFound } from "@/lib/api";
import { ROLES, toRole } from "@/lib/constants";
import type { UserCreateInput, UserUpdateInput } from "@/lib/validations";
import type { PublicUser } from "@/types";

const publicSelect = {
  id: true,
  name: true,
  email: true,
  username: true,
  displayUsername: true,
  image: true,
  role: true,
  isActive: true,
  pendingApproval: true,
  declinedAt: true,
  createdAt: true,
} as const;

type UserRow = {
  id: string;
  name: string;
  email: string;
  username: string | null;
  displayUsername: string | null;
  image: string | null;
  role: string;
  isActive: boolean;
  pendingApproval: boolean;
  declinedAt: Date | null;
  createdAt: Date;
};

/** Narrow the database row's String role to the Role union. */
function toPublicUser({ displayUsername, ...row }: UserRow): PublicUser {
  return { ...row, username: shownUsername(row.username, displayUsername), role: toRole(row.role) };
}

/**
 * Check a username is free, the way the username plugin stores it (lowercase).
 * Returns what to write: `username` lowercase, `displayUsername` as typed.
 */
async function claimUsername(
  typed: string,
  exceptUserId?: string,
): Promise<{ username: string; displayUsername: string }> {
  const displayUsername = typed.trim();
  const username = displayUsername.toLowerCase();
  const taken = await prisma.user.findFirst({
    where: { username, ...(exceptUserId ? { NOT: { id: exceptUserId } } : {}) },
    select: { id: true },
  });
  if (taken) throw conflict("That username is taken", { username: ["That username is taken"] });
  return { username, displayUsername };
}

export async function listUsers(search?: string): Promise<PublicUser[]> {
  const term = search?.trim();
  const rows = await prisma.user.findMany({
    where: term
      ? {
          OR: [
            { name: { contains: term, mode: "insensitive" } },
            { email: { contains: term, mode: "insensitive" } },
            { username: { contains: term, mode: "insensitive" } },
          ],
        }
      : undefined,
    select: publicSelect,
    orderBy: [{ createdAt: "desc" }],
  });
  return rows.map(toPublicUser);
}

export async function getUser(userId: string): Promise<PublicUser> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: publicSelect,
  });
  if (!user) throw notFound("User");
  return toPublicUser(user);
}

/**
 * Create a user as an Admin.
 *
 * Deliberately does *not* call `auth.api.signUpEmail`. Sign-up ends by minting
 * a session for the account it just created, and the `nextCookies()` plugin
 * copies that Set-Cookie onto whatever response is in flight — so adding a user
 * would sign the Admin out of their own browser and in as the person they had
 * just added. Creating a user is administration, not authentication.
 *
 * Instead this repeats what Better Auth's sign-up handler does — hash with the
 * configured hasher, create the user, link a `credential` account — and stops
 * before the session. The password still verifies at login because the hash
 * comes from the same `ctx.password` used there; the Admin's session is
 * untouched. Never write the Account row with a hand-rolled hash.
 *
 * Ids come from Better Auth (`internalAdapter`) because the auth tables declare
 * `id String @id` with no database default — see the note in lib/auth.ts.
 */
export async function createUser(input: UserCreateInput): Promise<PublicUser> {
  const email = input.email.trim().toLowerCase();

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existing) throw conflict("A user with this email already exists");
  const names = await claimUsername(input.username);

  const ctx = await auth.$context;

  // Hashed before the insert so a hasher failure cannot leave a user behind,
  // which is the order sign-up uses for the same reason.
  const password = await ctx.password.hash(input.password);

  const created = await ctx.internalAdapter.createUser({
    name: input.name.trim(),
    email,
    ...names,
    emailVerified: false,
    // Set here rather than accepted from a sign-up body: `role` is
    // `input: false` in the auth config so clients cannot choose their own.
    role: input.role,
    // An Admin adding someone is the approval; only a sign-up waits for one.
    isActive: true,
    pendingApproval: false,
  });
  if (!created?.id) throw badRequest("Could not create the account");

  try {
    await ctx.internalAdapter.linkAccount({
      userId: created.id,
      accountId: created.id,
      providerId: "credential",
      password,
    });
  } catch (error) {
    // Without the credential row the account can never sign in, yet its email
    // is taken — undo rather than leave an Admin with an unusable user.
    await prisma.user.delete({ where: { id: created.id } }).catch(() => {});
    throw error;
  }

  return getUser(created.id);
}

export async function updateUser(
  userId: string,
  input: UserUpdateInput,
  actingUserId: string,
): Promise<PublicUser> {
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true },
  });
  if (!target) throw notFound("User");

  // Guard rails: an admin must not be able to lock themselves out, and the last
  // remaining admin must not be demoted or disabled.
  const isSelf = userId === actingUserId;
  const losingAdmin =
    target.role === ROLES.ADMIN &&
    ((input.role !== undefined && input.role !== ROLES.ADMIN) ||
      input.isActive === false);

  if (isSelf && input.isActive === false) {
    throw badRequest("You cannot disable your own account");
  }
  if (isSelf && input.role !== undefined && input.role !== ROLES.ADMIN) {
    throw badRequest("You cannot remove your own Admin role");
  }
  if (losingAdmin) {
    const otherAdmins = await prisma.user.count({
      where: { role: ROLES.ADMIN, isActive: true, NOT: { id: userId } },
    });
    if (otherAdmins === 0) {
      throw badRequest("At least one active Admin must remain");
    }
  }

  const names = input.username !== undefined ? await claimUsername(input.username, userId) : undefined;

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...names,
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      // Letting someone in is what approves a sign-up.
      ...(input.isActive ? { pendingApproval: false, declinedAt: null } : {}),
    },
    select: publicSelect,
  });
  return toPublicUser(updated);
}

/**
 * Set a new password for another user, as an Admin.
 *
 * There is no email transport, so this is how a forgotten password is
 * recovered. It repeats what Better Auth's admin plugin does — hash with the
 * configured hasher, update the `credential` account or link one if the user
 * has none — and then ends every session the user has, so whoever held the
 * old password is signed out too. Admins change their own password from the
 * account menu, which asks for the current one.
 */
export async function resetUserPassword(
  userId: string,
  newPassword: string,
  actingUserId: string,
): Promise<void> {
  if (userId === actingUserId) {
    throw badRequest("Change your own password from your account menu");
  }

  const ctx = await auth.$context;
  if (!(await ctx.internalAdapter.findUserById(userId))) throw notFound("User");

  const password = await ctx.password.hash(newPassword);
  const accounts = await ctx.internalAdapter.findAccounts(userId);
  if (accounts.some((account) => account.providerId === "credential")) {
    await ctx.internalAdapter.updatePassword(userId, password);
  } else {
    await ctx.internalAdapter.linkAccount({
      userId,
      accountId: userId,
      providerId: "credential",
      password,
    });
  }
  await ctx.internalAdapter.deleteUserSessions(userId);
}

/**
 * Delete a user.
 *
 * Refused when the user owns execution history, because those rows are the
 * audit trail — disable the account instead.
 */
export async function deleteUser(userId: string, actingUserId: string) {
  if (userId === actingUserId) {
    throw badRequest("You cannot delete your own account");
  }

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      _count: { select: { executions: true, createdProjects: true } },
    },
  });
  if (!target) throw notFound("User");

  if (target._count.executions > 0 || target._count.createdProjects > 0) {
    throw conflict(
      "This user has test history and cannot be deleted. Disable the account instead.",
    );
  }

  if (target.role === ROLES.ADMIN) {
    const otherAdmins = await prisma.user.count({
      where: { role: ROLES.ADMIN, isActive: true, NOT: { id: userId } },
    });
    if (otherAdmins === 0) {
      throw badRequest("At least one active Admin must remain");
    }
  }

  await prisma.user.delete({ where: { id: userId } });
}

/**
 * Decline a sign-up. The account is kept, switched off, so the person is told
 * they were declined when they sign in; an Admin can still approve it, or
 * delete it to let them sign up again. Only someone still waiting: another
 * Admin may have approved them meanwhile.
 */
export async function declineSignUp(userId: string): Promise<PublicUser> {
  const { count } = await prisma.user.updateMany({
    where: { id: userId, pendingApproval: true },
    data: { pendingApproval: false, isActive: false, declinedAt: new Date() },
  });
  if (count === 0) throw conflict("This person is no longer waiting for approval. Refresh the page.");
  return getUser(userId);
}

/** How many sign-ups wait for an Admin to approve them. */
export async function countPendingApprovals(): Promise<number> {
  return prisma.user.count({ where: { pendingApproval: true } });
}

export async function getUserStats() {
  const grouped = await prisma.user.groupBy({
    by: ["role"],
    _count: { _all: true },
  });
  return Object.fromEntries(grouped.map((g) => [g.role, g._count._all]));
}
