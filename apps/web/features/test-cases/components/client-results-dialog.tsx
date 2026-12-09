"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, errorMessage } from "@/utils/api-client";
import type { ClientResultsPreview, ClientResultsSummary } from "@/types";

/**
 * Import client results: the UAT checklist the client filled in and returned.
 * Choosing the file previews what it would record; nothing is written until
 * "Record results". Only results are read — never the case text.
 */
export function ClientResultsDialog({
  projectId,
  open,
  onOpenChange,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ClientResultsPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toRecord = preview ? preview.results.passed + preview.results.failed + preview.results.blocked : 0;

  function reset() {
    setFile(null);
    setPreview(null);
    setError(null);
    if (input.current) input.current.value = "";
  }

  function handleOpenChange(next: boolean) {
    if (busy) return;
    if (!next) reset();
    onOpenChange(next);
  }

  async function choose(next: File | null) {
    setFile(next);
    setPreview(null);
    setError(null);
    if (!next) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", next);
      setPreview(await api.post<ClientResultsPreview>(`/api/projects/${projectId}/client-results/preview`, form));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function record() {
    if (!file) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const result = await api.post<ClientResultsSummary>(`/api/projects/${projectId}/client-results`, form);
      toast.success(`Recorded ${result.recorded} client result${result.recorded === 1 ? "" : "s"}`, {
        description: `${result.results.passed} Pass · ${result.results.failed} Fail · ${result.results.blocked} Blocked`,
      });
      reset();
      onOpenChange(false);
      router.refresh();
    } catch (failure) {
      toast.error(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import client results</DialogTitle>
          <DialogDescription>
            Upload the UAT checklist the client filled in and returned. Each result becomes the case&apos;s latest
            result, labelled with the client&apos;s name. The test case text is never changed.
          </DialogDescription>
        </DialogHeader>

        <input
          ref={input}
          type="file"
          accept=".xlsx"
          className="hidden"
          onChange={(event) => void choose(event.target.files?.[0] ?? null)}
        />
        <Button variant="outline" className="w-full justify-start" disabled={busy} onClick={() => input.current?.click()}>
          {busy && !preview ? <Loader2 className="mr-2 size-4 animate-spin" /> : <FileUp className="mr-2 size-4" />}
          <span className="truncate">{file ? file.name : "Choose the returned checklist (.xlsx)"}</span>
        </Button>

        {error && (
          <Alert variant="destructive">
            <AlertTriangle className="size-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {preview && (
          <div className="space-y-3 rounded-md border p-3 text-sm">
            <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">Checklist</dt>
              <dd className="font-mono text-xs leading-5">{preview.checklistNo ?? "—"}</dd>
              <dt className="text-muted-foreground">Tested on</dt>
              <dd>{preview.environmentName ?? "Not one of this project's environments"}</dd>
              <dt className="text-muted-foreground">Tested by</dt>
              <dd>{preview.testers.join(", ") || "Not filled in (recorded as “Client”)"}</dd>
            </dl>
            <p>
              <span className="font-medium">{toRecord} result{toRecord === 1 ? "" : "s"} to record:</span>{" "}
              <span className="text-status-passed">{preview.results.passed} Pass</span> ·{" "}
              <span className="text-status-failed">{preview.results.failed} Fail</span> ·{" "}
              <span className="text-status-blocked">{preview.results.blocked} Blocked</span>
            </p>
            {preview.blank > 0 && (
              <p className="text-muted-foreground">
                {preview.blank} row{preview.blank === 1 ? "" : "s"} not verified (no Verifier or result): skipped.
              </p>
            )}
            {preview.problems.length > 0 && (
              <div>
                <p className="font-medium text-status-blocked">
                  {preview.problems.length} row{preview.problems.length === 1 ? "" : "s"} can&apos;t be recorded:
                </p>
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                  {preview.problems.map((problem) => (
                    <li key={`${problem.row}-${problem.tcId}`}>
                      Row {problem.row}
                      {problem.tcId && <span className="font-mono"> {problem.tcId}</span>}: {problem.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy || !preview || toRecord === 0} onClick={() => void record()}>
            {busy && preview && <Loader2 className="mr-2 size-4 animate-spin" />}
            Record {toRecord > 0 ? `${toRecord} ` : ""}result{toRecord === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
