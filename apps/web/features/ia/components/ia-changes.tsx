"use client";

import { IA_FIELD_LABELS, IA_LEVEL_LABELS, type IaChangeDto, type IaItemDto } from "@wetestcase/dto";
import { cn } from "@/lib/utils";
import { diffLines } from "@/utils/line-diff";

const BADGES: Record<IaChangeDto["kind"], { label: string; className: string }> = {
  ADDED: { label: "New", className: "border-status-passed/30 bg-status-passed/10 text-status-passed" },
  CHANGED: { label: "Changed", className: "border-status-blocked/30 bg-status-blocked/10 text-status-blocked" },
  REMOVED: { label: "Removed", className: "border-status-failed/30 bg-status-failed/10 text-status-failed" },
};

export function IaChangeBadge({ kind, version }: { kind: IaChangeDto["kind"]; version?: number | null }) {
  const badge = BADGES[kind];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none",
        badge.className,
      )}
    >
      {badge.label}
      {version ? ` in v${version}` : ""}
    </span>
  );
}

/** "60 new", coloured as the badge on each such item; nothing for none. */
export function IaChangeCount({ kind, count }: { kind: IaChangeDto["kind"]; count: number }) {
  if (count === 0) return null;
  const badge = BADGES[kind];
  return (
    <span className={cn("shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums", badge.className)}>
      {count} {badge.label.toLowerCase()}
    </span>
  );
}

const fieldLabel = (field: IaChangeDto["fields"][number]) =>
  field === "level" ? "Level" : field === "parentCode" ? "Parent" : IA_FIELD_LABELS[field];

const valueOf = (item: IaItemDto, field: IaChangeDto["fields"][number]) =>
  field === "level" ? IA_LEVEL_LABELS[item.level] : field === "parentCode" ? (item.parentCode ?? "") : item[field];

/** Each changed field, its old lines struck out above the new ones. */
export function FieldDiff({ change, item }: { change: IaChangeDto; item: IaItemDto }) {
  if (change.kind !== "CHANGED" || !change.before) return null;
  return (
    <div className="space-y-2">
      {change.fields.map((field) => (
        <div key={field}>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{fieldLabel(field)}</p>
          <div className="mt-0.5 rounded-md border bg-muted/30 p-2 font-mono text-xs">
            {diffLines(valueOf(change.before!, field), valueOf(item, field)).map((line, index) => (
              <div
                key={index}
                className={cn(
                  "whitespace-pre-wrap break-words",
                  line.kind === "removed" && "bg-status-failed/10 text-status-failed line-through",
                  line.kind === "added" && "bg-status-passed/10 text-status-passed",
                )}
              >
                {line.kind === "removed" ? "− " : line.kind === "added" ? "+ " : "  "}
                {line.text || " "}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What a version changed, item by item. */
export function ChangeList({ items, changes }: { items: IaItemDto[]; changes: IaChangeDto[] }) {
  if (!changes.length) return <p className="text-sm text-muted-foreground">No changes.</p>;
  const byCode = new Map(items.map((item) => [item.code, item]));
  return (
    <ul className="divide-y rounded-md border">
      {changes.map((change) => {
        const item = byCode.get(change.code) ?? change.before!;
        return (
          <li key={`${change.kind}:${change.code}`} className="space-y-2 px-3 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{change.code}</span>
              <span className={cn("font-medium", change.kind === "REMOVED" && "line-through")}>{item.name}</span>
              <span className="text-xs text-muted-foreground">{IA_LEVEL_LABELS[item.level]}</span>
              <IaChangeBadge kind={change.kind} />
            </div>
            {change.kind === "CHANGED" && <FieldDiff change={change} item={item} />}
          </li>
        );
      })}
    </ul>
  );
}
