"use client";

import "@fontsource/noto-sans-khmer/khmer-400.css";
import "@fontsource/noto-sans-khmer/khmer-600.css";

import { useEffect, useState } from "react";
import { ChevronRight, Copy, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { TAG_NAMES, type Check, type TlvNode, type ValidationResult } from "@/utils/khqr";
import { detailRows, FORMAT_ONLY_NOTE, khqrReport, STATUS_LABELS } from "@/utils/khqr-report";
import type { DecodedQr } from "@/utils/qr-decode";
import { drawQr } from "@/utils/qr-image";

import { ChecksTable } from "./checks-table";
import { LOOK } from "./status-look";

/** The app's fonts, then one served by the app for Khmer, which not every device has. */
const KHMER_SANS = { fontFamily: 'ui-sans-serif, system-ui, "Noto Sans Khmer", sans-serif' };
const KHMER_MONO = { fontFamily: 'ui-monospace, Menlo, Consolas, "Noto Sans Khmer", monospace' };

const OVERALL = { VALID: "PASS", VALID_WITH_WARNINGS: "WARNING", INVALID: "FAIL" } as const;

export function KhqrResult({
  result,
  qr,
  onReset,
}: {
  result: ValidationResult;
  qr: DecodedQr;
  onReset: () => void;
}) {
  const { problem, technical } = result;
  const overall = LOOK[OVERALL[result.status]];
  const checks: Check[] = [
    {
      id: "qr",
      title: "QR found",
      status: "PASS",
      reason: qr.scale === 1 ? "One QR was found." : `One QR was found after enlarging the image ${qr.scale}×.`,
    },
    ...result.checks,
  ];

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied`);
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  }

  return (
    <div className="space-y-4" style={KHMER_SANS}>
      <section role="status" className={cn("flex gap-3 rounded-lg border p-4", overall.box)}>
        <overall.icon className={cn("mt-0.5 size-6 shrink-0", overall.text)} aria-hidden />
        <div className="min-w-0 space-y-1">
          <h2 className="text-lg font-semibold">{STATUS_LABELS[result.status]}</h2>
          {problem ? (
            <>
              <p className="break-words text-sm">{problem.reason}</p>
              {problem.fix && (
                <p className="break-words text-sm">
                  <span className="font-medium">How to fix:</span> {problem.fix}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm">All checks passed.</p>
          )}
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void copy(technical.payload, "Payload")}>
          <Copy className="mr-2 size-4" />
          Copy payload
        </Button>
        <Button variant="outline" onClick={() => void copy(khqrReport(result, checks, qr), "Report")}>
          <Copy className="mr-2 size-4" />
          Copy report
        </Button>
        <Button onClick={onReset}>
          <RotateCcw className="mr-2 size-4" />
          Check another
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <ScanCard qr={qr} invalid={result.status === "INVALID"} />
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Payment details</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2 text-sm">
              {detailRows(result).map(({ label, value }) => (
                <div key={label} className="grid grid-cols-[8rem_1fr] gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-words font-medium leading-relaxed">{value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>

      <ChecksTable checks={checks} />

      <details className="group rounded-lg border bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
          Technical details
        </summary>
        <div className="space-y-4 border-t p-4 text-sm">
          <dl className="space-y-2">
            {[
              ["First 16 bytes", technical.firstBytesHex],
              ["Size", `${technical.byteCount} bytes, ${technical.characterCount} characters`],
              ["QR version", qr.version ?? "—"],
              ["Error correction", qr.ecLevel ?? "—"],
              ["CRC in the QR", technical.crc.declared ?? "—"],
              [technical.hasBom ? "CRC with the BOM" : "CRC calculated", technical.crc.calculated ?? "—"],
              ...(technical.hasBom ? [["CRC without the BOM", technical.crc.calculatedWithoutBom ?? "—"]] : []),
            ].map(([label, value]) => (
              <div key={label} className="grid grid-cols-[8rem_1fr] gap-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words font-mono text-xs leading-5">{value}</dd>
              </div>
            ))}
          </dl>
          <div>
            <h3 className="mb-1 font-medium">Tags</h3>
            {technical.tlv.length ? (
              <TlvTree nodes={technical.tlv} />
            ) : (
              <p className="text-muted-foreground">No tag could be read.</p>
            )}
          </div>
          <div>
            <h3 className="mb-1 font-medium">Raw payload</h3>
            <p className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs leading-6" style={KHMER_MONO}>
              {technical.hasBom && (
                <mark className="mr-0.5 rounded bg-status-failed px-1 text-white" title="Hidden bytes EF BB BF">
                  BOM
                </mark>
              )}
              {technical.hasBom ? technical.payload.slice(1) : technical.payload}
            </p>
          </div>
        </div>
      </details>

      <p className="text-xs text-muted-foreground">{FORMAT_ONLY_NOTE}</p>
    </div>
  );
}

/** The QR on screen, to scan with a real banking app. */
function ScanCard({ qr, invalid }: { qr: DecodedQr; invalid: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSrc(null);
    setFailed(false);
    drawQr(qr)
      .then((url) => live && setSrc(url))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [qr]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Scan with a bank app</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-center">
        <div className="mx-auto aspect-square w-full max-w-72 overflow-hidden rounded-md border bg-white">
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element -- a generated data URL
            <img src={src} alt="The uploaded QR, to scan" className="size-full" />
          ) : (
            <p className="flex h-full items-center justify-center text-xs text-neutral-500">
              {failed ? "Could not draw this QR" : "Drawing…"}
            </p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Drawn again from the uploaded QR, with exactly the same content
          {invalid && ", so its problems are still in it"}. Confirming the payment in a real app sends real money.
        </p>
      </CardContent>
    </Card>
  );
}

function TlvTree({ nodes, parent }: { nodes: TlvNode[]; parent?: string }) {
  return (
    <ul className={cn("space-y-1 text-xs", parent && "ml-2 mt-1 border-l pl-3")}>
      {nodes.map((node, index) => {
        const name = TAG_NAMES[parent ? `${parent}.${node.tag}` : node.tag];
        return (
          <li key={index} className="leading-5">
            <span className="font-mono font-semibold">{node.tag}</span>
            <span className="text-muted-foreground">
              {name && ` ${name}`} · length {String(node.length).padStart(2, "0")}
            </span>
            {!node.children?.length && (
              <span className="ml-2 break-all" style={KHMER_MONO}>
                {node.value}
              </span>
            )}
            {!!node.children?.length && <TlvTree nodes={node.children} parent={node.tag} />}
          </li>
        );
      })}
    </ul>
  );
}
