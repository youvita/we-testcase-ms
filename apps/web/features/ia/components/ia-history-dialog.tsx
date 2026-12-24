"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { IaVersionDto, IaVersionSummaryDto } from "@wetestcase/dto";
import { api, downloadFile, errorMessage } from "@/utils/api-client";
import { formatDateTime } from "@/utils/format";

import { ChangeList } from "./ia-changes";

const ORIGIN_LABELS: Record<IaVersionSummaryDto["origin"], string> = {
  AI: "Drafted by AI",
  EXCEL: "Imported from Excel",
  MANUAL: "Edited by hand",
};

/** Every applied version of the IA: who applied it, from what, and what it changed. */
export function IaHistoryDialog({
  projectId,
  open,
  onOpenChange,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [versions, setVersions] = useState<IaVersionSummaryDto[] | null>(null);
  const [opened, setOpened] = useState<IaVersionDto | null>(null);
  const [loading, setLoading] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setOpened(null);
    api
      .get<IaVersionSummaryDto[]>(`/api/projects/${projectId}/ia/versions`)
      .then((loaded) => !cancelled && setVersions(loaded))
      .catch((error) => toast.error(errorMessage(error)));
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  async function openVersion(version: number) {
    setLoading(version);
    try {
      setOpened(await api.get<IaVersionDto>(`/api/projects/${projectId}/ia/versions/${version}`));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(null);
    }
  }

  const download = (version: number) =>
    downloadFile(`/api/projects/${projectId}/ia/export?version=${version}`).catch((error) =>
      toast.error(errorMessage(error)),
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{opened ? `IA version ${opened.version}` : "IA history"}</DialogTitle>
          <DialogDescription>
            {opened
              ? `${ORIGIN_LABELS[opened.origin]}, applied by ${opened.appliedBy?.name ?? "someone"} ${formatDateTime(opened.appliedAt)}.`
              : "Each applied version, newest first. A version keeps the whole IA as it was, and what it changed."}
          </DialogDescription>
        </DialogHeader>

        {opened ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setOpened(null)}>
                <ArrowLeft className="mr-1.5 size-4" />
                All versions
              </Button>
              <Button size="sm" variant="outline" onClick={() => download(opened.version!)}>
                <Download className="mr-1.5 size-4" />
                Download as Excel
              </Button>
            </div>
            {opened.sources.length > 0 && (
              <p className="text-sm text-muted-foreground">
                From {opened.sources.map((source) => `${source.title} v${source.version}${source.undone ? " (undone since)" : ""}`).join(", ")}
              </p>
            )}
            <ChangeList items={opened.items} changes={opened.changes} />
          </div>
        ) : versions === null ? (
          <div className="flex justify-center py-8">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : versions.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No version has been applied yet.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {versions.map((version) => (
              <li key={version.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
                <span className="w-10 font-mono font-medium">v{version.version}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate">{version.summary ?? ORIGIN_LABELS[version.origin]}</p>
                  <p className="text-xs text-muted-foreground">
                    {ORIGIN_LABELS[version.origin]} · applied by {version.appliedBy?.name ?? "someone"}{" "}
                    {formatDateTime(version.appliedAt)} · {version.itemCount} items
                    {version.sources.length > 0 &&
                      ` · from ${version.sources.map((source) => `${source.title} v${source.version}${source.undone ? " (undone since)" : ""}`).join(", ")}`}
                  </p>
                </div>
                <span className="text-xs text-muted-foreground">
                  {[
                    version.added && `${version.added} new`,
                    version.changed && `${version.changed} changed`,
                    version.removed && `${version.removed} removed`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <Button size="sm" variant="ghost" disabled={loading !== null} onClick={() => openVersion(version.version!)}>
                  {loading === version.version && <Loader2 className="mr-1.5 size-4 animate-spin" />}
                  Open
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
