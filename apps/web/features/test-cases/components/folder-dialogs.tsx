"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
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
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useQueryParams } from "@/hooks/use-query-params";
import { api, errorMessage } from "@/utils/api-client";
import { LIST_QUERY_COOKIE } from "../list-query";

/**
 * What the folder panel is asking for. A folder only groups modules
 * ("Authentication"); a module holds the cases, in sub-modules.
 */
export type FolderAction =
  | { kind: "new-folder" }
  | { kind: "rename-folder"; id: string; name: string }
  | { kind: "new-module"; folderId: string | null }
  | { kind: "rename-module"; id: string; name: string }
  | { kind: "rename-sub"; moduleId: string; name: string }
  | { kind: "merge-module"; id: string; name: string; count: number }
  | { kind: "move-module"; id: string; name: string; folderId: string | null };

type NamingAction = Extract<
  FolderAction,
  {
    kind:
      | "new-folder"
      | "rename-folder"
      | "new-module"
      | "rename-module"
      | "rename-sub";
  }
>;

const COPY: Record<
  NamingAction["kind"],
  { title: string; description: string; save: string }
> = {
  "new-folder": {
    title: "New folder",
    description:
      "A folder groups modules, such as Authentication for Login 2FA and Sign up. Then drag modules onto it, or use Move to folder… on a module.",
    save: "Create folder",
  },
  "rename-folder": {
    title: "Rename folder",
    description: "Its modules stay in it.",
    save: "Rename",
  },
  "new-module": {
    title: "New module",
    description:
      "Then drag test cases onto it, or use Move to… on selected cases. A sub-module is made by moving cases into one.",
    save: "Create module",
  },
  "rename-module": {
    title: "Rename module",
    description: "Its test cases stay in it, and keep their TC IDs.",
    save: "Rename",
  },
  "rename-sub": {
    title: "Rename sub-module",
    description:
      "Renaming it to another sub-module of this module merges the two.",
    save: "Rename",
  },
};

const PLACEHOLDER: Record<NamingAction["kind"], string> = {
  "new-folder": "e.g. Authentication",
  "rename-folder": "e.g. Authentication",
  "new-module": "e.g. 1.1 Login 2FA",
  "rename-module": "e.g. 1.1 Login 2FA",
  "rename-sub": "e.g. 1.1.2 OTP expiry",
};

/** A new folder or module, or a new name for a folder, module or sub-module. */
export function FolderNameDialog({
  projectId,
  action,
  onClose,
}: {
  projectId: string;
  action: FolderAction | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const { get, setParams } = useQueryParams({ rememberAs: LIST_QUERY_COOKIE });
  const naming =
    action && action.kind !== "merge-module" && action.kind !== "move-module"
      ? action
      : null;
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (naming)
      setName(
        naming.kind === "new-folder" || naming.kind === "new-module"
          ? ""
          : naming.name,
      );
  }, [naming]);

  async function save() {
    const trimmed = name.trim();
    if (!naming || !trimmed) return;
    setSaving(true);
    try {
      if (naming.kind === "new-folder") {
        await api.post(`/api/projects/${projectId}/module-folders`, {
          name: trimmed,
        });
        toast.success(`Created "${trimmed}"`);
      } else if (naming.kind === "rename-folder") {
        await api.patch(`/api/module-folders/${naming.id}`, { name: trimmed });
        toast.success(`Renamed to "${trimmed}"`);
      } else if (naming.kind === "new-module") {
        const made = await api.post<{ id: string }>(
          `/api/projects/${projectId}/modules`,
          { name: trimmed },
        );
        if (naming.folderId) {
          await api.post(`/api/modules/${made.id}/folder`, {
            folderId: naming.folderId,
          });
        }
        toast.success(`Created "${trimmed}"`);
      } else if (naming.kind === "rename-module") {
        await api.post(`/api/modules/${naming.id}/rename`, { name: trimmed });
        toast.success(`Renamed to "${trimmed}"`);
      } else {
        await api.post(`/api/projects/${projectId}/test-cases/sub-module`, {
          moduleId: naming.moduleId,
          from: naming.name,
          to: trimmed,
        });
        toast.success(`Renamed to "${trimmed}"`);
        // The list may be filtered by the old name: follow it to the new
        // one. Through setParams, whose path leaves out the basePath; one
        // read off window.location has it (/cases in production), and Next
        // would add it again, landing on a 404.
        if (
          get("moduleId") === naming.moduleId &&
          get("subModule") === naming.name
        ) {
          setParams({ subModule: trimmed });
        }
      }
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const copy = naming ? COPY[naming.kind] : null;
  return (
    <Dialog open={Boolean(naming)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{copy?.title}</DialogTitle>
          <DialogDescription>{copy?.description}</DialogDescription>
        </DialogHeader>
        <form
          id="folder-name-form"
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Label htmlFor="folder-name">Name</Label>
          <Input
            id="folder-name"
            value={name}
            maxLength={120}
            autoFocus
            autoComplete="off"
            placeholder={naming ? PLACEHOLDER[naming.kind] : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </form>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="folder-name-form"
            disabled={saving || !name.trim()}
          >
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            {copy?.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Moves a module's cases into another module, then removes it. */
export function MergeModuleDialog({
  action,
  modules,
  onClose,
  onMerged,
}: {
  action: FolderAction | null;
  modules: { id: string; name: string; count: number }[];
  onClose: () => void;
  onMerged: (fromId: string) => void;
}) {
  const router = useRouter();
  const merging = action?.kind === "merge-module" ? action : null;
  const [target, setTarget] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (merging) setTarget("");
  }, [merging]);

  async function merge() {
    if (!merging || !target) return;
    setSaving(true);
    try {
      const result = await api.post<{ moved: number; into: string }>(
        `/api/modules/${merging.id}/merge`,
        {
          targetModuleId: target,
        },
      );
      toast.success(`Merged "${merging.name}" into "${result.into}"`);
      onMerged(merging.id);
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={Boolean(merging)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Merge &ldquo;{merging?.name}&rdquo;</DialogTitle>
          <DialogDescription>
            Moves its {merging?.count ?? 0} test case
            {merging?.count === 1 ? "" : "s"} (and any in the Trash) into the
            module you choose, then removes &ldquo;{merging?.name}&rdquo;.
            Sub-modules, TC IDs, results and links stay.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="merge-module-target">Merge into</Label>
          <Select value={target || undefined} onValueChange={setTarget}>
            <SelectTrigger id="merge-module-target">
              <SelectValue placeholder="Choose a module" />
            </SelectTrigger>
            <SelectContent>
              {modules
                .filter((mod) => mod.id !== merging?.id)
                .map((mod) => (
                  <SelectItem key={mod.id} value={mod.id}>
                    {mod.name} ({mod.count})
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void merge()} disabled={saving || !target}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            Merge
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The Move to folder select's value for "no folder". */
const NO_FOLDER = "none";

/** Puts a module in a folder, or takes it out of any. */
export function MoveModuleDialog({
  action,
  folders,
  onClose,
}: {
  action: FolderAction | null;
  folders: { id: string; name: string }[];
  onClose: () => void;
}) {
  const router = useRouter();
  const moving = action?.kind === "move-module" ? action : null;
  const [target, setTarget] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (moving) setTarget(moving.folderId ?? NO_FOLDER);
  }, [moving]);

  async function move() {
    if (!moving || !target) return;
    setSaving(true);
    try {
      const result = await api.post<{ folder: string | null }>(
        `/api/modules/${moving.id}/folder`,
        { folderId: target === NO_FOLDER ? null : target },
      );
      toast.success(
        result.folder
          ? `Moved "${moving.name}" to "${result.folder}"`
          : `"${moving.name}" is in no folder now`,
      );
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={Boolean(moving)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Move &ldquo;{moving?.name}&rdquo; to a folder
          </DialogTitle>
          <DialogDescription>
            Only where the module is listed changes: its test cases, sub-modules
            and TC IDs stay as they are.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="move-module-target">Folder</Label>
          <Select value={target || undefined} onValueChange={setTarget}>
            <SelectTrigger id="move-module-target">
              <SelectValue placeholder="Choose a folder" />
            </SelectTrigger>
            <SelectContent>
              {folders.map((folder) => (
                <SelectItem key={folder.id} value={folder.id}>
                  {folder.name}
                </SelectItem>
              ))}
              <SelectItem value={NO_FOLDER}>No folder</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            onClick={() => void move()}
            disabled={
              saving || !target || target === (moving?.folderId ?? NO_FOLDER)
            }
          >
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
