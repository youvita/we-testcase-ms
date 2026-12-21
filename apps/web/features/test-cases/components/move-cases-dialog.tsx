"use client";

import { useEffect, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api, errorMessage } from "@/utils/api-client";
import type { SubModuleOption, TestCaseListItem } from "@/types";

import { SubModuleField } from "./sub-module-field";

const NEW_MODULE = "__new-module__";

/**
 * Move the selected cases to a module — one of the project's or a new one —
 * and a sub-module there, or none. Choosing their own module only changes
 * the sub-module. TC IDs, results, scripts and links stay.
 */
export function MoveCasesDialog({
  projectId,
  cases,
  modules,
  subModules,
  open,
  onOpenChange,
  onSaved,
}: {
  projectId: string;
  cases: TestCaseListItem[];
  modules: { id: string; name: string }[];
  subModules: SubModuleOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [moduleId, setModuleId] = useState("");
  const [newModule, setNewModule] = useState("");
  const [subModule, setSubModule] = useState("");
  const [saving, setSaving] = useState(false);

  // Start from where they are, when they are all in one place.
  useEffect(() => {
    if (!open) return;
    const fromModules = new Set(cases.map((item) => item.moduleId));
    const fromSubs = new Set(cases.map((item) => item.subModule ?? ""));
    setModuleId(fromModules.size === 1 ? [...fromModules][0]! : "");
    setNewModule("");
    setSubModule(
      fromModules.size === 1 && fromSubs.size === 1 ? [...fromSubs][0]! : "",
    );
  }, [open, cases]);

  const creating = moduleId === NEW_MODULE;
  const names = creating
    ? []
    : [
        ...new Set(
          subModules
            .filter((sub) => sub.moduleId === moduleId)
            .map((sub) => sub.name),
        ),
      ];
  const count = `${cases.length} test case${cases.length === 1 ? "" : "s"}`;
  const ready = creating ? newModule.trim() !== "" : moduleId !== "";

  async function save() {
    if (!ready) return;
    setSaving(true);
    try {
      const result = await api.post<{ updated: number; moduleName: string }>(
        `/api/projects/${projectId}/test-cases/move`,
        {
          ids: cases.map((item) => item.id),
          ...(creating ? { newModule: newModule.trim() } : { moduleId }),
          subModule: subModule.trim(),
        },
      );
      const place = subModule.trim()
        ? `${result.moduleName} › ${subModule.trim()}`
        : result.moduleName;
      toast.success(
        `Moved ${result.updated} test case${result.updated === 1 ? "" : "s"} to ${place}`,
      );
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move {count}</DialogTitle>
          <DialogDescription>
            To another module, a sub-module, or both. TC IDs, results, scripts
            and requirement links stay as they are.
          </DialogDescription>
        </DialogHeader>

        <form
          id="move-cases-form"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="move-module">Module</Label>
            <Select
              value={moduleId || undefined}
              onValueChange={(value) => {
                setModuleId(value);
                // Sub-modules belong to a module: a new one starts without.
                setSubModule("");
              }}
            >
              <SelectTrigger id="move-module">
                <SelectValue placeholder="Choose a module" />
              </SelectTrigger>
              <SelectContent>
                {modules.map((mod) => (
                  <SelectItem key={mod.id} value={mod.id}>
                    {mod.name}
                  </SelectItem>
                ))}
                <SelectSeparator />
                <SelectItem value={NEW_MODULE} className="text-primary">
                  + New module…
                </SelectItem>
              </SelectContent>
            </Select>
            {creating && (
              <Input
                aria-label="New module name"
                value={newModule}
                maxLength={120}
                autoFocus
                placeholder="e.g. Payments"
                onChange={(event) => setNewModule(event.target.value)}
              />
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="move-sub-module">Sub-module</Label>
            <SubModuleField
              // A fresh field per module, so "new sub-module" typing resets.
              key={moduleId}
              id="move-sub-module"
              names={names}
              value={subModule}
              onChange={setSubModule}
              allowNone
            />
            <p className="text-xs text-muted-foreground">
              Leave empty for no sub-module.
            </p>
          </div>
        </form>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="move-cases-form"
            disabled={saving || !ready}
          >
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
