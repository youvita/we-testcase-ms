import { ROLES, ROLE_VALUES, type Role } from "@/lib/constants";

/**
 * Single source of truth for "who may do what".
 *
 * Every API route and every server page derives its access decision from these
 * helpers rather than comparing role strings inline, so the read-only Developer
 * guarantee is enforced in exactly one place.
 */

/** Everyone signed in. */
export const ALL_ROLES: readonly Role[] = ROLE_VALUES;
/** Those who change projects, requirements and test cases, and record results. */
export const EDITOR_ROLES: readonly Role[] = [ROLES.ADMIN, ROLES.PO, ROLES.QA];
/** Those who decide what is right: verify, answer questions, accept drafts. */
export const PO_ROLES: readonly Role[] = [ROLES.ADMIN, ROLES.PO];

function isOneOf(roles: readonly Role[], role: string | undefined | null): boolean {
  return roles.includes(role as Role);
}

export function isAdmin(role: Role | string | undefined | null): boolean {
  return role === ROLES.ADMIN;
}

export function isPO(role: Role | string | undefined | null): boolean {
  return role === ROLES.PO;
}

export function isQA(role: Role | string | undefined | null): boolean {
  return role === ROLES.QA;
}

export function isDeveloper(role: Role | string | undefined | null): boolean {
  return role === ROLES.DEVELOPER;
}

/** Create/rename/delete projects and modules. */
export function canManageProjects(role: Role | string | undefined | null) {
  return isOneOf(EDITOR_ROLES, role);
}

/** Import Excel, create/edit/delete test cases. */
export function canManageTestCases(role: Role | string | undefined | null) {
  return isOneOf(EDITOR_ROLES, role);
}

/** Record an execution result, comment, or screenshot. */
export function canExecuteTests(role: Role | string | undefined | null) {
  return isOneOf(EDITOR_ROLES, role);
}

/**
 * Join the discussion on a test case.
 *
 * Open to every signed-in role — a comment is a conversation, not a result, so
 * it does not touch the execution audit trail the Developer restriction exists
 * to protect.
 */
export function canComment(role: Role | string | undefined | null) {
  return isOneOf(ALL_ROLES, role);
}

/**
 * Ask the PO to clarify a requirement, draft or case — QA, and POs and
 * admins too: one PO asks another. A question is answered by a PO or an
 * admin other than the one who asked it.
 */
export function canAskPo(role: Role | string | undefined | null) {
  return isOneOf(EDITOR_ROLES, role);
}

/** Whether a reply answers a question: from a PO or an admin, not the one who asked. */
export function answersQuestion(author: { id: string; role: Role | string }, askerId: string) {
  return canAnswerPo(author.role) && author.id !== askerId;
}

/** Answer such a question. */
export function canAnswerPo(role: Role | string | undefined | null) {
  return isOneOf(PO_ROLES, role);
}

/** The PO confirms requirements before their drafts can become test cases. */
export function canVerifyRequirements(role: Role | string | undefined | null) {
  return isOneOf(PO_ROLES, role);
}

/** Accept AI drafts as test cases: the sign-off that they are ready to test. */
export function canAcceptDrafts(role: Role | string | undefined | null) {
  return isOneOf(PO_ROLES, role);
}

/**
 * Set the developer's side of the triage state — investigating, fix ready,
 * won't fix, not a bug.
 *
 * QA is excluded from these: they exist so engineering can answer a failure
 * without editing the test result, and letting QA set them too would blur the
 * line they draw.
 */
export function canSetFixStatus(role: Role | string | undefined | null) {
  return isOneOf(PO_ROLES, role) || isDeveloper(role);
}

/**
 * Claim a case as being retested.
 *
 * A tester's own step in the hand-off, and only theirs: a developer cannot know that
 * someone has started re-running the case. It says nothing about the outcome —
 * recording the execution does that, and clears this back to none.
 */
export function canMarkRetesting(role: Role | string | undefined | null) {
  return isOneOf(EDITOR_ROLES, role);
}

/** Download Excel/PDF reports. Developers may read reports too. */
export function canExportReports(role: Role | string | undefined | null) {
  return isOneOf(ALL_ROLES, role);
}

/** Manage user accounts and role assignment. */
export function canManageUsers(role: Role | string | undefined | null) {
  return isAdmin(role);
}

/** Everyone signed in may read test data. */
export function canViewTestData(role: Role | string | undefined | null) {
  return isOneOf(ALL_ROLES, role);
}
