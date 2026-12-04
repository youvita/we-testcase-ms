/**
 * Payment APIs answer "generate QR" with the QR's text (a KHQR / EMVCo string
 * such as "00020101021229…6304ABCD"), not a picture. These find such texts in
 * a recorded response body so the run page can draw them as scannable codes.
 *
 * The body is the runner's text — pretty JSON, possibly cut short — so it is
 * read with a pattern rather than parsed: a value cut off mid-way is skipped.
 */

export type QrPayload = {
  /** The field it came from ("qrCode"), or "Response" for a plain-text body. */
  label: string;
  value: string;
};

/** An EMVCo merchant-presented QR (KHQR and most bank QRs): "000201" + init method. */
const EMV_QR = /^000201\d{2}/;
/** A field holding a QR's text — not its id, type, image or expiry. */
const QR_KEY = /qr/i;
const NOT_QR_TEXT = /(id|type|status|at|date|time|expir\w*|image|img|url|link|path|file|base64)$/i;
const IMAGE_VALUE = /^data:|\.(png|jpe?g|gif|svg|webp)(\?.*)?$/i;
/** A QR holds at most ~2950 bytes; anything longer is not one. */
const MAX_LENGTH = 2000;
const MIN_LENGTH = 20;

const KEY_VALUE = /"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

function unescape(raw: string): string | null {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return null;
  }
}

function looksLikeQr(key: string, value: string): boolean {
  if (value.length < MIN_LENGTH || value.length > MAX_LENGTH) return false;
  if (EMV_QR.test(value)) return true;
  return QR_KEY.test(key) && !NOT_QR_TEXT.test(key) && !IMAGE_VALUE.test(value);
}

export function findQrPayloads(body: string | null | undefined): QrPayload[] {
  if (!body) return [];
  const found: QrPayload[] = [];
  const seen = new Set<string>();

  const trimmed = body.trim();
  if (EMV_QR.test(trimmed) && !/[\r\n]/.test(trimmed) && trimmed.length <= MAX_LENGTH) {
    return [{ label: "Response", value: trimmed }];
  }

  for (const match of body.matchAll(KEY_VALUE)) {
    const key = unescape(match[1]!);
    const value = unescape(match[2]!);
    if (key === null || value === null || seen.has(value)) continue;
    if (!looksLikeQr(key, value)) continue;
    seen.add(value);
    found.push({ label: key, value });
  }
  return found;
}
