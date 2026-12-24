import { AppTour } from "@/components/coach-marks/tours";
import { AssistantProvider } from "@/features/assistant/assistant-provider";
import { MobileNav } from "@/components/layout/mobile-nav";
import { NotificationBell } from "@/components/layout/notification-bell";
import { RailNav } from "@/components/layout/sidebar-nav";
import { UserGuideDialog } from "@/components/layout/user-guide-button";
import { UserMenu } from "@/components/layout/user-menu";
import { canManageUsers } from "@/lib/permissions";
import { requireUser } from "@/lib/session";
import { countPendingApprovals } from "@/services/user.service";

export default async function AppLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Authoritative gate. The middleware only checks for a cookie's presence.
  const user = await requireUser();
  // Sign-ups to approve, shown on the Users link.
  const approvals = canManageUsers(user.role) ? await countPendingApprovals() : 0;

  return (
    <AssistantProvider user={{ id: user.id, name: user.name, role: user.role }}>
    <div className="group/shell min-h-screen bg-muted/30">
      {/* The menu as a rail on desktop; the mobile sheet shows it in full. */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[4.5rem] lg:block">
        <RailNav role={user.role} approvals={approvals} />
      </aside>

      {/* A page may dock a column beside the rail ([data-docked-panel], e.g.
          the test case folders); the page then starts after it, at the
          width the column sets in --docked-panel-w. */}
      <div className="lg:pl-[4.5rem] lg:group-has-[[data-docked-panel]]/shell:pl-[calc(4.5rem+var(--docked-panel-w,320px))]">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background px-4 sm:px-6">
          <MobileNav role={user.role} approvals={approvals} />
          <div className="flex-1" />
          <NotificationBell />
          <UserMenu user={user} />
        </header>

        {/* Beside a docked column the page takes the full width left, so the
            table gets the room instead of empty margins. */}
        <main className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 sm:py-8 lg:group-has-[[data-docked-panel]]/shell:max-w-none">
          {children}
        </main>
      </div>

      {/* The first-time guide around the app; once per person. */}
      <AppTour userId={user.id} name={user.name} role={user.role} />
      {/* Opened from "User guide" in the sidebar. */}
      <UserGuideDialog />
    </div>
    </AssistantProvider>
  );
}
