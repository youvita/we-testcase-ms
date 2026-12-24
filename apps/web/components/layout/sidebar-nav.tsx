"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FlaskConical } from "lucide-react";

import { cn } from "@/lib/utils";
import type { Role } from "@/lib/constants";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/lib/constants";

import { isNavItemActive, navItemsForRole } from "./nav-config";
import { UserGuideButton } from "./user-guide-button";

/** Sign-ups waiting for approval, on the Users link. */
function ApprovalCount({ count, className }: { count: number; className?: string }) {
  if (count === 0) return null;
  return (
    <span
      className={cn(
        "flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-semibold text-black",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> waiting for approval</span>
    </span>
  );
}

/**
 * Primary navigation. Rendered inside the fixed desktop sidebar and inside the
 * mobile sheet, so it takes `onNavigate` to let the sheet close itself.
 */
export function SidebarNav({
  role,
  approvals,
  onNavigate,
}: {
  role: Role;
  approvals: number;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const items = navItemsForRole(role);

  return (
    <div className="flex h-full flex-col gap-6 bg-sidebar text-sidebar-foreground">
      <Link
        href="/dashboard"
        onClick={onNavigate}
        className="flex items-center gap-2.5 px-4 pt-5 text-white"
      >
        <span className="flex size-8 items-center justify-center rounded-lg bg-white/10">
          <FlaskConical className="size-4" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold leading-tight">
            WeTestCase
          </span>
          <span className="block truncate text-xs text-sidebar-foreground/60">
            Test management
          </span>
        </span>
      </Link>

      <nav className="flex-1 space-y-1 px-2" aria-label="Main">
        {items.map((item) => {
          const active = isNavItemActive(item, pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              // What the first-time guide points at: nav-dashboard, nav-projects…
              data-tour={`nav${item.href.replace(/\//g, "-")}`}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-sidebar-accent text-white"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-white",
              )}
            >
              <item.icon className="size-4 shrink-0" aria-hidden />
              {item.label}
              {item.showsApprovals && <ApprovalCount count={approvals} className="ml-auto" />}
            </Link>
          );
        })}
      </nav>

      <div className="px-2">
        <UserGuideButton onClick={onNavigate} />
      </div>

      <div className="-mt-4 border-t border-sidebar-border px-4 py-4">
        <p className="text-xs font-medium text-sidebar-foreground/80">
          Signed in as {ROLE_LABELS[role]}
        </p>
        <p className="mt-0.5 text-xs leading-snug text-sidebar-foreground/50">
          {ROLE_DESCRIPTIONS[role]}
        </p>
      </div>
    </div>
  );
}

/**
 * The desktop menu as a narrow rail: the app's mark, then each item as an
 * icon with its name under it, the user guide at the foot. A page may dock a
 * column of its own beside it (the test case folders).
 */
export function RailNav({ role, approvals }: { role: Role; approvals: number }) {
  const pathname = usePathname();
  const items = navItemsForRole(role);

  return (
    <div className="flex h-full flex-col items-center gap-4 bg-sidebar py-3 text-sidebar-foreground">
      <Link
        href="/dashboard"
        className="flex size-10 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/15"
        title={`WeTestCase · signed in as ${ROLE_LABELS[role]}: ${ROLE_DESCRIPTIONS[role]}`}
        aria-label="WeTestCase home"
      >
        <FlaskConical className="size-5" aria-hidden />
      </Link>

      <nav className="flex w-full flex-1 flex-col gap-1 px-1.5" aria-label="Main">
        {items.map((item) => {
          const active = isNavItemActive(item, pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              data-tour={`nav${item.href.replace(/\//g, "-")}`}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex flex-col items-center gap-1 rounded-lg px-1 py-2 text-[11px] font-medium transition-colors",
                active
                  ? "bg-sidebar-accent text-white"
                  : "text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-white",
              )}
            >
              <item.icon className="size-5 shrink-0" aria-hidden />
              <span className="w-full truncate text-center">{item.label}</span>
              {item.showsApprovals && <ApprovalCount count={approvals} className="absolute right-1.5 top-1" />}
            </Link>
          );
        })}
      </nav>

      <div className="w-full px-1.5">
        <UserGuideButton
          className="flex-col gap-1 px-1 py-2 text-[11px] [&>svg]:size-5"
          label="Guide"
        />
      </div>
    </div>
  );
}
