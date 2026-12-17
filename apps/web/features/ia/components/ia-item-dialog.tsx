"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  IA_CHANGE_TYPES,
  IA_PRIORITIES,
  IA_FIELD_LABELS,
  IA_LEVEL_LABELS,
  IA_LEVELS,
  IA_TEXT_FIELDS,
  type IaItemDto,
  type IaTextField,
  type IaVersionDto,
} from "@wetestcase/dto";
import { api, errorMessage } from "@/utils/api-client";

const NONE = "__none";

const HINTS: Partial<Record<IaTextField, string>> = {
  description: "Why the business needs it, in one line.",
  navigationPath: "Where the user finds it, e.g. Home > Payments > Payment History. On a sub-feature too: repeat its parent's path.",
  steps: "What the user does and what the system does, e.g. 1. Tap Filter 2. Pick dates 3. Tap Apply -> only records in the range are listed.",
  nextScreen: "Screen, dialog or message after the last step, e.g. Payment Details; Export dialog; Success toast. If it does not change: Stays on Payment History.",
  rules: "Rules and limits, and what goes wrong: no records, invalid input, access denied.",
  openQuestions: "Anything still to confirm, one per line.",
};

const LONG: IaTextField[] = ["description", "steps", "rules", "openQuestions"];

type Target =
  /** A new item under `parent` (null: a new module). */
  | { mode: "add"; parent: IaItemDto | null }
  | { mode: "edit"; item: IaItemDto };

/** Add an item to the proposed IA, or change one's text. */
export function IaItemDialog({
  projectId,
  target,
  onClose,
  onSaved,
  beforeSave,
}: {
  projectId: string;
  target: Target | null;
  /** Run first, e.g. to start a proposal when none is waiting. */
  beforeSave?: () => Promise<void>;
  onClose: () => void;
  onSaved: (proposal: IaVersionDto) => void;
}) {
  const open = target !== null;
  const initial = (): Record<IaTextField, string> =>
    Object.fromEntries(
      // A new item is New unless changed here: the sheet needs a Change Type on every row.
      IA_TEXT_FIELDS.map((field) => [
        field,
        target?.mode === "edit" ? target.item[field] : field === "changeType" ? "New" : "",
      ]),
    ) as Record<IaTextField, string>;
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  // Filled afresh each time it opens.
  const [shown, setShown] = useState<Target | null>(null);
  if (target !== shown) {
    setShown(target);
    if (target) setValues(initial());
  }

  const level =
    target?.mode === "edit"
      ? target.item.level
      : target?.parent
        ? IA_LEVELS[IA_LEVELS.indexOf(target.parent.level) + 1]
        : "MODULE";
  const isModule = level === "MODULE";
  const set = (field: IaTextField, value: string) => setValues((previous) => ({ ...previous, [field]: value }));

  async function save() {
    if (!target) return;
    setBusy(true);
    try {
      await beforeSave?.();
      const proposal =
        target.mode === "edit"
          ? await api.patch<IaVersionDto>(
              `/api/projects/${projectId}/ia/proposal/items/${encodeURIComponent(target.item.code)}`,
              values,
            )
          : await api.post<IaVersionDto>(`/api/projects/${projectId}/ia/proposal/items`, {
              ...values,
              parentCode: target.parent?.code ?? null,
            });
      onSaved(proposal);
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const fields = IA_TEXT_FIELDS.filter((field) => !isModule || field === "name" || field === "changeType" || field === "description");

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {target?.mode === "edit"
              ? `Edit ${target.item.code} ${target.item.name}`
              : `New ${level ? IA_LEVEL_LABELS[level].toLowerCase() : "item"}${target?.mode === "add" && target.parent ? ` under ${target.parent.code} ${target.parent.name}` : ""}`}
          </DialogTitle>
          <DialogDescription>
            {target?.mode === "add"
              ? "It becomes the last item under its parent and gets the next Item ID, so no other item's ID moves."
              : "The Item ID, level and parent stay. The change waits in the proposal until it is applied."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {fields.map((field) => {
            const id = `ia-${field}`;
            if (field === "changeType" || field === "priority") {
              const options = field === "changeType" ? IA_CHANGE_TYPES : IA_PRIORITIES;
              return (
                <div key={field} className="space-y-1.5">
                  <Label htmlFor={id}>{IA_FIELD_LABELS[field]}</Label>
                  <Select value={values[field] || NONE} onValueChange={(value) => set(field, value === NONE ? "" : value)}>
                    <SelectTrigger id={id}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Not set</SelectItem>
                      {/* A value typed in the sheet that is not on the list stays choosable. */}
                      {[...new Set([...options, values[field]].filter(Boolean))].map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              );
            }
            return (
              <div key={field} className="space-y-1.5">
                <Label htmlFor={id}>
                  {IA_FIELD_LABELS[field]}
                  {field === "name" && " *"}
                </Label>
                {LONG.includes(field) ? (
                  <Textarea id={id} rows={field === "description" ? 2 : 4} value={values[field]} onChange={(event) => set(field, event.target.value)} />
                ) : (
                  <Input id={id} value={values[field]} onChange={(event) => set(field, event.target.value)} />
                )}
                {HINTS[field] && <p className="text-xs text-muted-foreground">{HINTS[field]}</p>}
              </div>
            );
          })}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !values.name.trim()} onClick={save}>
            {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
            {target?.mode === "add" ? "Add" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
