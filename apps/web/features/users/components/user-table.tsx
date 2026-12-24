"use client";

import { PaginationControls } from "@/components/shared/pagination-controls";
import { useClientPagination } from "@/hooks/use-client-pagination";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  KeyRound,
  MoreHorizontal,
  Pencil,
  Trash2,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ResetColumnsButton, useColumnLayout, type ColumnDef } from "@/components/shared/column-layout";
import { EmptyState } from "@/components/shared/empty-state";
import { RoleBadge } from "@/components/shared/priority-badge";
import { SearchInput } from "@/components/shared/search-input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  SCROLL_BOX,
  STICKY_HEADER,
  TableRow,
} from "@/components/ui/table";
import { ROLE_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { PublicUser } from "@/types";
import { api, errorMessage } from "@/utils/api-client";
import { formatDate, initials } from "@/utils/format";

import { ResetPasswordDialog } from "./reset-password-dialog";
import { UserFormDialog } from "./user-form-dialog";

type UserColumn = "user" | "role" | "status" | "createdAt";

const USER_COLUMNS: ColumnDef<UserColumn>[] = [
  { key: "user", label: "User", fill: true },
  { key: "role", label: "Role", width: 140 },
  { key: "status", label: "Status", width: 120 },
  { key: "createdAt", label: "Created", width: 140 },
];

function StatusPill({ isActive, declined }: { isActive: boolean; declined: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium",
        isActive
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "border-border bg-muted text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          isActive ? "bg-emerald-500" : "bg-muted-foreground/60",
        )}
        aria-hidden
      />
      {isActive ? "Active" : declined ? "Declined" : "Disabled"}
    </span>
  );
}

export function UserTable({
  users,
  currentUserId,
}: {
  users: PublicUser[];
  currentUserId: string;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<PublicUser | null>(null);
  const [deleting, setDeleting] = useState<PublicUser | null>(null);
  const [resetting, setResetting] = useState<PublicUser | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  // The whole list is already loaded server-side, so filtering here avoids a
  // round trip per keystroke.
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return users;
    return users.filter(
      (user) =>
        user.name.toLowerCase().includes(term) ||
        user.email.toLowerCase().includes(term) ||
        (user.username?.toLowerCase().includes(term) ?? false),
    );
  }, [users, search]);
  const paging = useClientPagination(filtered, search);
  const layout = useColumnLayout("wtc:users-layout", USER_COLUMNS, { trailing: 48 });

  async function toggleActive(user: PublicUser) {
    setPendingId(user.id);
    try {
      await api.patch<PublicUser>(`/api/users/${user.id}`, {
        isActive: !user.isActive,
      });
      toast.success(
        user.isActive ? `${user.name} was disabled` : user.declinedAt ? `${user.name} was approved` : `${user.name} was enabled`,
      );
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPendingId(null);
    }
  }

  async function confirmDelete(user: PublicUser) {
    try {
      await api.delete<{ deleted: boolean }>(`/api/users/${user.id}`);
      toast.success(`${user.name} was deleted`);
      setDeleting(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      // Rethrow so ConfirmDialog stays open and the admin can retry or cancel.
      throw error;
    }
  }

  if (users.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="No users yet"
        description="Add the first account to give your team access to this workspace."
      />
    );
  }

  return (
    <div data-tour="users-table" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search by name, username or email…"
          className="max-w-sm"
        />
        <ResetColumnsButton layout={layout} />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No matching users"
          description={`Nothing matched “${search.trim()}”. Try a different name, username or email.`}
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-background">
          <Table containerClassName={SCROLL_BOX} {...layout.tableProps}>
            {layout.colgroup}
            <TableHeader className={cn(STICKY_HEADER, "bg-background")}>
              <TableRow className={layout.headRowClassName}>
                {layout.order.map((column) =>
                  layout.head(
                    column,
                    <span className="block truncate">
                      {USER_COLUMNS.find((c) => c.key === column)!.label}
                    </span>,
                  ),
                )}
                <TableHead className="text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.pageItems.map((user) => {
                const isSelf = user.id === currentUserId;
                const isPending = pendingId === user.id;

                return (
                  <TableRow key={user.id}>
                    {layout.order.map((column) => {
                      switch (column) {
                        case "user":
                          return (
                            <TableCell key={column} {...layout.cell(column, "py-3")}>
                              <UserCell user={user} isSelf={isSelf} />
                            </TableCell>
                          );
                        case "role":
                          return (
                            <TableCell key={column} {...layout.cell(column)}>
                              <RoleBadge role={user.role} />
                            </TableCell>
                          );
                        case "status":
                          return (
                            <TableCell key={column} {...layout.cell(column)}>
                              <StatusPill isActive={user.isActive} declined={user.declinedAt !== null} />
                            </TableCell>
                          );
                        case "createdAt":
                          return (
                            <TableCell
                              key={column}
                              {...layout.cell(column, "whitespace-nowrap text-sm text-muted-foreground")}
                            >
                              {formatDate(user.createdAt)}
                            </TableCell>
                          );
                      }
                    })}
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            disabled={isPending}
                            aria-label={`Actions for ${user.name}`}
                          >
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          <DropdownMenuLabel>Manage</DropdownMenuLabel>
                          <DropdownMenuItem onSelect={() => setEditing(user)}>
                            <Pencil className="size-4" aria-hidden />
                            Edit
                          </DropdownMenuItem>

                          {isSelf ? (
                            <DropdownMenuItem
                              disabled
                              onSelect={(event) => event.preventDefault()}
                            >
                              <KeyRound className="size-4" aria-hidden />
                              Reset password — use your account menu
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem onSelect={() => setResetting(user)}>
                              <KeyRound className="size-4" aria-hidden />
                              Reset password
                            </DropdownMenuItem>
                          )}

                          {isSelf ? (
                            <DropdownMenuItem
                              disabled
                              // Radix keeps disabled items in the tree, so the
                              // reason is visible rather than the action simply
                              // missing.
                              onSelect={(event) => event.preventDefault()}
                            >
                              <UserX className="size-4" aria-hidden />
                              Disable — not your own account
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              onSelect={() => void toggleActive(user)}
                            >
                              {user.isActive ? (
                                <UserX className="size-4" aria-hidden />
                              ) : (
                                <UserCheck className="size-4" aria-hidden />
                              )}
                              {user.isActive ? "Disable" : user.declinedAt ? `Approve as ${ROLE_LABELS[user.role]}` : "Enable"}
                            </DropdownMenuItem>
                          )}

                          <DropdownMenuSeparator />

                          {isSelf ? (
                            <DropdownMenuItem
                              disabled
                              onSelect={(event) => event.preventDefault()}
                            >
                              <Trash2 className="size-4" aria-hidden />
                              Delete — not your own account
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onSelect={() => setDeleting(user)}
                            >
                              <Trash2 className="size-4" aria-hidden />
                              Delete
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {filtered.length > 0 && (
        <PaginationControls
          page={paging.page}
          pageSize={paging.pageSize}
          total={paging.total}
          totalPages={paging.totalPages}
          onPageChange={paging.setPage}
          onPageSizeChange={paging.setPageSize}
        />
      )}

      {editing && (
        <UserFormDialog
          mode="edit"
          user={editing}
          currentUserId={currentUserId}
          open
          onOpenChange={(next) => {
            if (!next) setEditing(null);
          }}
        />
      )}

      {resetting && (
        <ResetPasswordDialog
          user={resetting}
          open
          onOpenChange={(next) => {
            if (!next) setResetting(null);
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(next) => {
            if (!next) setDeleting(null);
          }}
          title={`Delete ${deleting.name}?`}
          description="This permanently removes the account. Users with test history cannot be deleted — disable them instead."
          confirmLabel="Delete user"
          onConfirm={() => confirmDelete(deleting)}
        />
      )}
    </div>
  );
}

/** A user's avatar, name and how they sign in. */
function UserCell({ user, isSelf }: { user: PublicUser; isSelf: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar className="size-8 shrink-0">
        {user.image && <AvatarImage src={user.image} alt="" />}
        <AvatarFallback className="text-xs">{initials(user.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">
          {user.name}
          {isSelf && <span className="ml-2 text-xs font-normal text-muted-foreground">(you)</span>}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {user.username && <>@{user.username} · </>}
          {user.email}
        </p>
      </div>
    </div>
  );
}
