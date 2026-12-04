"use client";

import type { ReactNode } from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";

import { CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * A card header that opens and closes its card: the title row is the
 * button, with arrows on the right — apart to open, together to close.
 */
export function CollapsibleCardHeader({
  expanded,
  onToggle,
  title,
  description,
  actions,
}: {
  expanded: boolean;
  onToggle: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons beside the toggle, e.g. a "more" menu — outside it, so a click does not fold the card. */
  actions?: ReactNode;
}) {
  const Icon = expanded ? ChevronsDownUp : ChevronsUpDown;
  return (
    <CardHeader className={cn("space-y-1", !expanded && "pb-6")}>
      {/* The title row is the toggle; the description stays outside it, so
          it can hold links of its own. */}
      {actions ? (
        // Actions sit before the arrows, so the arrows stay at the far right
        // and line up with the other cards'. Both the title and the arrows fold.
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggle}
            className="-m-1 flex min-w-0 flex-1 items-center rounded-md p-1 text-left hover:bg-muted/40"
          >
            <CardTitle className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-base">{title}</CardTitle>
          </button>
          <div className="-my-1 flex shrink-0 items-center gap-1">{actions}</div>
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? "Fold" : "Unfold"}
            onClick={onToggle}
            // mr-1: the arrows end where the plain header's do — that one is
            // w-full, so its -m-1 shifts it left and leaves 8px on the right.
            className="-my-1 mr-1 rounded-md p-1 hover:bg-muted/40"
          >
            <Icon className="size-4 text-muted-foreground" aria-hidden />
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="-m-1 flex w-full items-center gap-2 rounded-md p-1 text-left hover:bg-muted/40"
        >
          <CardTitle className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-base">{title}</CardTitle>
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      )}
      {description && (
        <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">{description}</CardDescription>
      )}
    </CardHeader>
  );
}
