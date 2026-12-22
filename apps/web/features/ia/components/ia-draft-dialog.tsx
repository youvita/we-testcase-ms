"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  AI_MODELS,
  AI_MODEL_LABELS,
  type AiJobDto,
  type AiModel,
  type RequirementDocDto,
} from "@wetestcase/dto";
import { api } from "@/utils/api-client";

import type { StartAi } from "@/features/requirements/components/requirements-workspace";

/** The documents an IA can be drafted from: not API specs, and not the IA document itself. */
export function draftableDocs(docs: RequirementDocDto[]) {
  return docs.filter((doc) => !doc.isApiSpec && !doc.iaManaged);
}

/**
 * Generate the IA from the PRD and FRD uploaded under Documents (step 1):
 * pick them, and the AI's draft waits as a proposal on the IA page.
 */
export function IaDraftDialog({
  projectId,
  docs,
  hasIa,
  outdatedDocIds = [],
  open,
  onOpenChange,
  startAi,
}: {
  projectId: string;
  docs: RequirementDocDto[];
  /** The project already has an IA: the draft is compared with it. */
  hasIa: boolean;
  /** Documents the IA used an earlier version of. */
  outdatedDocIds?: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  startAi: StartAi;
}) {
  const choices = draftableDocs(docs);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [model, setModel] = useState<AiModel>("sonnet");
  const [instructions, setInstructions] = useState("");
  const [removeUnmentioned, setRemoveUnmentioned] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  /**
   * What the IA has not taken in: documents it was not generated from, and
   * ones with a newer version. A release's file of only its changes is read
   * on its own, not with the full v1 again. Nothing new: all of them, to
   * read again.
   */
  const fresh = (doc: RequirementDocDto) => !doc.iaSource || outdatedDocIds.includes(doc.id);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const unread = hasIa ? choices.filter(fresh) : choices;
      setSelected(new Set((unread.length ? unread : choices).map((doc) => doc.id)));
    }
  }

  const toggle = (id: string, on: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function start() {
    setBusy(true);
    try {
      const docIds = [...selected];
      const started = await startAi(() =>
        api.post<AiJobDto>(`/api/projects/${projectId}/ia/draft`, {
          docIds,
          model,
          instructions: instructions.trim() || undefined,
          removeUnmentioned: hasIa && removeUnmentioned,
        }),
      );
      if (started) onOpenChange(false);
      // Refused, e.g. a draft already under way that this page missed:
      // refetch, so it shows in the AI jobs list with its Cancel.
      else router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Generate the IA from the PRD and FRD</DialogTitle>
          <DialogDescription>
            Pick the PRD and FRD. The AI reads them into modules, features and sub-features, each with its navigation path, steps and
            next screen.{" "}
            {hasIa
              ? "Items the IA already has keep their Item IDs, so their requirements and test cases stay linked."
              : "You review the draft before it is applied, then download it as the IA Excel file."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Documents</Label>
            {choices.length === 0 ? (
              <p className="text-sm text-muted-foreground">Add the PRD and FRD with Add document first.</p>
            ) : (
              <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-md border p-2">
                {choices.map((doc) => (
                  <label key={doc.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox checked={selected.has(doc.id)} onCheckedChange={(on) => toggle(doc.id, on === true)} />
                    <span className="truncate">{doc.title}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {hasIa && (outdatedDocIds.includes(doc.id) ? "newer version · " : doc.iaSource ? "in the IA · " : "new · ")}
                      {doc.kind} · v{doc.version}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {hasIa &&
                "Ticked: what the IA has not taken in yet. A file of only a release's changes is read on its own; the IA keeps what earlier documents gave it. "}
              A PRD is read for background when an FRD is picked too, and read itself when it is the only one.
            </p>
          </div>

          {hasIa && (
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={removeUnmentioned}
                onCheckedChange={(on) => setRemoveUnmentioned(on === true)}
              />
              <span>
                These documents describe the whole product
                <span className="block text-xs text-muted-foreground">
                  Propose removing IA items they no longer mention. Leave it off when they cover only part of the
                  product: the draft then only adds and updates.
                </span>
              </span>
            </label>
          )}

          <div className="space-y-2">
            <Label>AI model</Label>
            <Select value={model} onValueChange={(value) => setModel(value as AiModel)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AI_MODELS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {AI_MODEL_LABELS[option].label} — {AI_MODEL_LABELS[option].hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ia-instructions">Extra instructions (optional)</Label>
            <Textarea
              id="ia-instructions"
              rows={3}
              placeholder="e.g. The mobile app and the admin portal are separate modules. Leave out the reports section."
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy || selected.size === 0} onClick={start}>
            {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
            Generate IA
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
