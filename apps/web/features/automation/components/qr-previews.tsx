"use client";

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";

import { findQrPayloads, type QrPayload } from "@/utils/qr-payload";

/**
 * The QR codes a response's text describes, drawn so QA can scan them with a
 * banking app to test the payment. Nothing shows when there are none.
 */
export function QrPreviews({ body }: { body: string | null }) {
  const payloads = useMemo(() => findQrPayloads(body), [body]);
  if (payloads.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-xs text-muted-foreground">QR code{payloads.length > 1 ? "s" : ""} from the response</p>
      <div className="flex flex-wrap gap-3">
        {payloads.map((payload) => (
          <QrImage key={payload.value} payload={payload} />
        ))}
      </div>
    </div>
  );
}

function QrImage({ payload }: { payload: QrPayload }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSrc(null);
    setFailed(false);
    QRCode.toDataURL(payload.value, { errorCorrectionLevel: "M", margin: 2, width: 240 })
      .then((url) => live && setSrc(url))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [payload.value]);

  return (
    <figure className="w-[200px] rounded-md border bg-white p-2">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- a generated data URL
        <img src={src} alt={`QR code of ${payload.label}`} className="h-auto w-full" />
      ) : (
        <div className="flex aspect-square items-center justify-center text-xs text-neutral-500">
          {failed ? "Could not draw this QR" : "Drawing…"}
        </div>
      )}
      <figcaption className="mt-1 flex items-center justify-between gap-2 text-xs text-neutral-700">
        <span className="truncate font-mono" title={payload.value}>{payload.label}</span>
        {src && (
          <a href={src} download={`${payload.label}.png`} className="shrink-0 underline">
            Save
          </a>
        )}
      </figcaption>
    </figure>
  );
}
