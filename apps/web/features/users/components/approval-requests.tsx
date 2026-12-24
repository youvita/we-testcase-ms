"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ROLE_LABELS, ROLE_VALUES, type Role } from "@/lib/constants";
import type { PublicUser } from "@/types";
import { api, errorMessage } from "@/utils/api-client";
import { formatDateTime } from "@/utils/format";

/** People who signed up themselves: an Admin picks their role and lets them in, or declines. */
export function ApprovalRequests({ users }: { users: PublicUser[] }) {
  if (users.length === 0) return null;
  return (
    <section aria-labelledby="approvals-title" className="overflow-hidden rounded-lg border border-amber-500/40 bg-background">
      <div className="flex items-center gap-2 border-b bg-amber-500/10 px-4 py-3">
        <UserPlus className="size-4 shrink-0" aria-hidden />
        <h2 id="approvals-title" className="text-sm font-medium">
          {users.length} {users.length === 1 ? "person is" : "people are"} waiting for approval
        </h2>
      </div>
      <ul className="max-h-96 divide-y overflow-y-auto">
        {users.map((user) => (
          <ApprovalRow key={user.id} user={user} />
        ))}
      </ul>
    </section>
  );
}

function ApprovalRow({ user }: { user: PublicUser }) {
  const router = useRouter();
  const [role, setRole] = useState<Role>(user.role);
  const [saving, setSaving] = useState(false);
  const [declining, setDeclining] = useState(false);

  async function approve() {
    setSaving(true);
    try {
      await api.patch<PublicUser>(`/api/users/${user.id}`, { role, isActive: true });
      toast.success(`${user.name} can now sign in as ${ROLE_LABELS[role]}`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function decline() {
    try {
      await api.post<PublicUser>(`/api/users/${user.id}/decline`, {});
      toast.success(`${user.name}'s request was declined`);
      setDeclining(false);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      // Rethrow so the dialog stays open to retry or cancel.
      throw error;
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate text-sm font-medium">{user.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {user.username && <>@{user.username} · </>}
          {user.email} · signed up {formatDateTime(user.createdAt)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Select value={role} onValueChange={(next) => setRole(next as Role)} disabled={saving}>
          <SelectTrigger className="h-9 w-32" aria-label={`Role for ${user.name}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLE_VALUES.map((value) => (
              <SelectItem key={value} value={value}>
                {ROLE_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" className="h-9" disabled={saving} onClick={() => void approve()}>
          {saving ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Check className="mr-2 size-4" aria-hidden />}
          Approve
        </Button>
        <Button size="sm" variant="outline" className="h-9" disabled={saving} onClick={() => setDeclining(true)}>
          Decline
        </Button>
      </div>
      <ConfirmDialog
        open={declining}
        onOpenChange={setDeclining}
        title={`Decline ${user.name}?`}
        description="They are told when they try to sign in. You can still approve them later from the list below, or delete them there so they can sign up again."
        confirmLabel="Decline"
        onConfirm={decline}
      />
    </li>
  );
}
