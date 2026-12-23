import type { Metadata } from "next";

import { Breadcrumbs } from "@/components/layout/breadcrumbs";
import { PageHeader } from "@/components/shared/page-header";
import { KhqrChecker } from "@/features/khqr/components/khqr-checker";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "KHQR checker" };

/** Check a KHQR picture. All of it happens in the browser: nothing is sent here. */
export default async function QrCheckerPage() {
  await requireUser();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Breadcrumbs items={[{ label: "KHQR checker" }]} />
      <PageHeader
        title="KHQR checker"
        description="Upload a QR image to see whether it is a valid KHQR, and if not, exactly why."
      />
      <KhqrChecker />
    </div>
  );
}
