import { CircleCheck, CircleX, TriangleAlert, type LucideIcon } from "lucide-react";

import type { CheckStatus } from "@/utils/khqr";

/** How a check's status looks, in the table and in the overall result. */
export const LOOK: Record<CheckStatus, { icon: LucideIcon; text: string; box: string }> = {
  PASS: { icon: CircleCheck, text: "text-status-passed", box: "border-status-passed/40 bg-status-passed/10" },
  WARNING: { icon: TriangleAlert, text: "text-status-blocked", box: "border-status-blocked/40 bg-status-blocked/10" },
  FAIL: { icon: CircleX, text: "text-status-failed", box: "border-status-failed/40 bg-status-failed/10" },
};
