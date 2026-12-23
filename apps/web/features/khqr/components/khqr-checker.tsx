"use client";

import { useEffect, useRef, useState } from "react";
import { ImageUp, Loader2 } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { validateKhqr, type ValidationResult } from "@/utils/khqr";
import type { DecodedQr } from "@/utils/qr-decode";

import { KhqrResult } from "./khqr-result";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_BYTES = 10 * 1024 * 1024;

type State =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "error"; title: string; message: string }
  | { kind: "done"; result: ValidationResult; qr: DecodedQr };

/** Pick, drop or paste a picture; see what is wrong with its QR. Nothing leaves the browser. */
export function KhqrChecker() {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  /** Counts pictures, so a slow one does not replace the result of a later one. */
  const latest = useRef(0);

  async function check(files: File[]) {
    const current = ++latest.current;
    const show = (next: State) => {
      if (current === latest.current) setState(next);
    };
    const file = files[0];
    if (!file) return;
    if (files.length > 1) {
      return show({ kind: "error", title: "One image at a time", message: "Upload only one QR image." });
    }
    if (!TYPES.includes(file.type)) {
      return show({ kind: "error", title: "Unsupported file", message: "Use a PNG, JPG or WebP image." });
    }
    if (file.size > MAX_BYTES) {
      return show({ kind: "error", title: "Image too large", message: "Use an image of at most 10 MB." });
    }
    show({ kind: "reading" });
    try {
      const { decodeImage } = await import("../decode-image");
      const outcome = await decodeImage(file);
      if (outcome.kind === "none") {
        show({
          kind: "error",
          title: "No QR found",
          message: "There is no readable QR in this image. Use a sharper image, or crop it closer to the QR.",
        });
      } else if (outcome.kind === "several") {
        show({
          kind: "error",
          title: "Several QRs found",
          message: "Upload an image with only one QR, or crop it to the one to check.",
        });
      } else {
        show({ kind: "done", qr: outcome.qr, result: validateKhqr(outcome.qr.bytes, new Date()) });
      }
    } catch (error) {
      show({
        kind: "error",
        title: "Could not read the image",
        message: error instanceof Error ? error.message : "Try another image.",
      });
    }
  }

  const checkRef = useRef(check);
  useEffect(() => {
    checkRef.current = check;
  });
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      // Pasting into a text box, e.g. the assistant's, is not for this page.
      if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable=true]")) return;
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length) return;
      event.preventDefault();
      void checkRef.current(files);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  if (state.kind === "done") {
    return <KhqrResult result={state.result} qr={state.qr} onReset={() => setState({ kind: "idle" })} />;
  }

  const reading = state.kind === "reading";
  return (
    <div className="space-y-4">
      {state.kind === "error" && (
        <Alert variant="destructive">
          <AlertTitle>{state.title}</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          void check([...event.dataTransfer.files]);
        }}
        className={cn(
          "flex min-h-64 flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed bg-card p-6 text-center transition-colors",
          dragging && "border-primary bg-accent",
        )}
      >
        {reading ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-5 animate-spin" aria-hidden />
            Reading the QR…
          </p>
        ) : (
          <>
            <ImageUp className="size-8 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">Drop a QR image here, or paste a screenshot</p>
            <Button onClick={() => input.current?.click()}>Choose image</Button>
            <p className="text-xs text-muted-foreground">
              PNG, JPG or WebP, max 10 MB. The image stays in your browser: it is not uploaded.
            </p>
          </>
        )}
        <input
          ref={input}
          type="file"
          accept={TYPES.join(",")}
          className="hidden"
          aria-label="QR image"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void check(files);
          }}
        />
      </div>
    </div>
  );
}
