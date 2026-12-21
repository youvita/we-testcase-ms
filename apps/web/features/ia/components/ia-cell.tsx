"use client";

import { useState } from "react";

import { cn } from "@/lib/utils";

/**
 * One cell of the IA table, edited where it is, as in the IA sheet: click to
 * edit, Enter (Ctrl/⌘+Enter in a long text) or leaving the cell saves, Esc
 * puts it back. A list field (Change Type, Priority) is a dropdown.
 */
export function IaCell({
  value,
  editable,
  multiline = false,
  options,
  changed = false,
  saving = false,
  onSave,
}: {
  value: string;
  editable: boolean;
  /** Steps, rules and the like: several lines. */
  multiline?: boolean;
  /** The values a list field takes; the current one is kept even if not among them. */
  options?: readonly string[];
  /** The proposal changes this field: shown as such. */
  changed?: boolean;
  saving?: boolean;
  onSave: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  const commit = (next: string) => {
    setEditing(false);
    if (next.trim() !== value.trim()) onSave(next.trim());
  };

  if (editing && options) {
    const choices = value && !options.includes(value) ? [value, ...options] : options;
    return (
      <select
        autoFocus
        className="w-full rounded border bg-background px-1 py-0.5 text-sm"
        defaultValue={value}
        onChange={(event) => commit(event.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(event) => event.key === "Escape" && setEditing(false)}
      >
        <option value="">—</option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    );
  }

  if (editing) {
    return (
      <textarea
        autoFocus
        rows={multiline ? Math.min(8, Math.max(3, draft.split("\n").length + 1)) : 1}
        className="w-full resize-y rounded border bg-background px-1.5 py-1 text-sm leading-snug outline-none ring-primary/40 focus:ring-2"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setDraft(value);
            setEditing(false);
          }
          if (event.key === "Enter" && (!multiline || event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            commit(draft);
          }
        }}
      />
    );
  }

  return (
    <div
      role={editable ? "button" : undefined}
      tabIndex={editable ? 0 : undefined}
      title={value || undefined}
      className={cn(
        "min-h-5 whitespace-pre-line rounded [overflow-wrap:anywhere] px-1 -mx-1 line-clamp-4",
        editable && "cursor-text hover:bg-muted/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary/40",
        changed && "bg-status-blocked/10",
        saving && "opacity-50",
      )}
      onClick={() => {
        if (!editable) return;
        setDraft(value);
        setEditing(true);
      }}
      onKeyDown={(event) => {
        if (editable && event.key === "Enter") {
          event.preventDefault();
          setDraft(value);
          setEditing(true);
        }
      }}
    >
      {value || (editable ? <span className="text-muted-foreground/40">—</span> : null)}
    </div>
  );
}
