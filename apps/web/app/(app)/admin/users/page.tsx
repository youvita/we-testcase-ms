import type { Metadata } from "next";

import { PageTour } from "@/components/coach-marks/tours";
import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { ApprovalRequests } from "@/features/users/components/approval-requests";
import { CreateUserButton } from "@/features/users/components/user-form-dialog";
import { UserTable } from "@/features/users/components/user-table";
import { ROLE_VALUES, ROLES, type Role } from "@/lib/constants";
import { requireRole } from "@/lib/session";
import { listUsers } from "@/services/user.service";

export const metadata: Metadata = { title: "Users" };

/** Plural role labels for the summary row; "QA" is already a plural-safe label. */
const ROLE_COUNT_LABELS: Record<Role, (count: number) => string> = {
  ADMIN: (count) => `${count} ${count === 1 ? "Admin" : "Admins"}`,
  PO: (count) => `${count} ${count === 1 ? "PO" : "POs"}`,
  QA: (count) => `${count} QA`,
  DEVELOPER: (count) => `${count} ${count === 1 ? "Developer" : "Developers"}`,
};

export default async function AdminUsersPage() {
  const admin = await requireRole(ROLES.ADMIN);
  const everyone = await listUsers();
  const waiting = everyone.filter((user) => user.pendingApproval);
  const users = everyone.filter((user) => !user.pendingApproval);

  // Derived from the list we already have — no extra service call.
  // `PublicUser.role` is already narrowed to Role by the service.
  const counts: Record<Role, number> = { ADMIN: 0, PO: 0, QA: 0, DEVELOPER: 0 };
  const accounts = users.filter((user) => !user.declinedAt);
  for (const user of accounts) {
    counts[user.role] += 1;
  }
  const summary = ROLE_VALUES.filter((role) => counts[role] > 0)
    .map((role) => ROLE_COUNT_LABELS[role](counts[role]))
    .join(" · ");

  return (
    <div className="space-y-6">
      <PageTour page="users" userId={admin.id} />
      <Breadcrumbs items={[{ label: "Users" }]} />

      <PageHeader
        title="Users"
        description="Create accounts, approve sign-ups, change roles and disable access for your team."
        actions={
          <span data-tour="users-add" className="inline-flex">
            <CreateUserButton />
          </span>
        }
      >
        <p className="text-sm text-muted-foreground">
          {accounts.length === 0
            ? "No accounts yet."
            : `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"} — ${summary}`}
        </p>
      </PageHeader>

      <ApprovalRequests users={waiting} />
      <UserTable users={users} currentUserId={admin.id} />
    </div>
  );
}
