"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import type { IaDto } from "@wetestcase/dto";
import { api, errorMessage } from "@/utils/api-client";

/** Which documents changed since the IA was generated from them, and what to do about it. */
export function IaOutdatedText({ sources, goBackTo }: { sources: IaDto["outdatedSources"]; goBackTo: number | null }) {
  const undone = sources.filter((source) => source.undone);
  const newer = sources.filter((source) => !source.undone);
  return (
    <>
      {newer.length > 0 && (
        <span className="block">
          <span className="font-medium">
            {newer.map((source) => `${source.title} is now v${source.currentVersion}`).join("; ")}.
          </span>{" "}
          <span className="text-muted-foreground">
            The IA was generated from {newer.map((source) => `v${source.usedVersion}`).join(", ")}. Regenerate it to take
            in what changed; you review the changes before they apply.
          </span>
        </span>
      )}
      {undone.length > 0 && (
        <span className="block">
          <span className="font-medium">
            {undone.map((source) => `Version ${source.usedVersion} of ${source.title} was undone`).join("; ")}.
          </span>{" "}
          <span className="text-muted-foreground">
            The IA still has what came from it.{" "}
            {goBackTo !== null
              ? `Go back to IA v${goBackTo} to take that out; you review the changes before they apply.`
              : "Remove the items that no longer apply on the IA page."}
          </span>
        </span>
      )}
    </>
  );
}

/** Propose the IA from before the undone version, then open it for review. */
export function IaGoBackButton({
  projectId,
  goBackTo,
  disabled,
  onProposed,
}: {
  projectId: string;
  goBackTo: number;
  disabled?: boolean;
  onProposed?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function propose() {
    setBusy(true);
    try {
      await api.post(`/api/projects/${projectId}/ia/go-back`);
      toast.success(`IA v${goBackTo} is proposed`, { description: "Review what it changes, then apply it." });
      router.refresh();
      onProposed?.();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => void propose()}>
      {busy ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <Undo2 className="mr-1.5 size-4" />}
      Go back to IA v{goBackTo}
    </Button>
  );
}
