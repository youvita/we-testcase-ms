import { readBarcodes } from "zxing-wasm/reader";

/**
 * Finding the QR in a picture, as raw bytes. Knows nothing of KHQR, nor where
 * the pixels come from (a canvas in the browser, an array in tests). The
 * caller prepares the zxing module: by default it would fetch it from a CDN.
 */

export type Pixels = { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number };

export type PixelSource = {
  width: number;
  height: number;
  /** The rectangle's pixels, enlarged by `scale`. */
  region: (x: number, y: number, width: number, height: number, scale: number) => Pixels;
};

export type DecodedQr = {
  /** Exactly as encoded: a BOM is still there. */
  bytes: Uint8Array;
  version: string | null;
  ecLevel: string | null;
  /** The enlargement it was read at. */
  scale: number;
};

export type DecodeOutcome = { kind: "found"; qr: DecodedQr } | { kind: "none" } | { kind: "several" };

const SCALES = [1, 2, 3, 4];
/** Largest canvas side every browser takes (Safari on iOS allows 4096 × 4096). */
const MAX_SIDE = 4096;
/** A big photo gains nothing from more pixels, and would take minutes. */
const MAX_ENLARGED_PIXELS = 64_000_000;

/** Where tiles start along one side: they overlap by half, so a small QR is whole in one of them. */
function starts(length: number, tile: number): number[] {
  if (length <= tile) return [0];
  const list: number[] = [];
  for (let at = 0; at + tile < length; at += Math.floor(tile / 2)) list.push(at);
  return [...list, length - tile];
}

export async function findQr(source: PixelSource): Promise<DecodeOutcome> {
  for (const scale of SCALES) {
    if (scale > 1 && source.width * source.height * scale * scale > MAX_ENLARGED_PIXELS) break;
    // Unenlarged, the picture is read whole; zxing shrinks large ones itself.
    const tile = scale === 1 ? Infinity : Math.floor(MAX_SIDE / scale);
    const found: { qr: DecodedQr; x: number; y: number; size: number }[] = [];
    for (const top of starts(source.height, tile)) {
      for (const left of starts(source.width, tile)) {
        const width = Math.min(tile, source.width);
        const height = Math.min(tile, source.height);
        const results = await readBarcodes(source.region(left, top, width, height, scale) as ImageData, {
          formats: ["QRCode"],
          tryHarder: true,
          maxNumberOfSymbols: 4,
        });
        for (const result of results) {
          const { topLeft, bottomRight } = result.position;
          const x = left + (topLeft.x + bottomRight.x) / 2 / scale;
          const y = top + (topLeft.y + bottomRight.y) / 2 / scale;
          const size = Math.hypot(bottomRight.x - topLeft.x, bottomRight.y - topLeft.y) / scale;
          // The same QR, seen again in the next tile.
          if (found.some((one) => Math.hypot(one.x - x, one.y - y) < one.size / 4)) continue;
          const extra = readExtra(result.extra);
          found.push({ x, y, size, qr: { bytes: new Uint8Array(result.bytes), ...extra, scale } });
        }
      }
    }
    if (found.length > 1) return { kind: "several" };
    if (found[0]) return { kind: "found", qr: found[0].qr };
  }
  return { kind: "none" };
}

function readExtra(json: string): { version: string | null; ecLevel: string | null } {
  try {
    const extra = JSON.parse(json) as { Version?: unknown; ECLevel?: unknown };
    return {
      version: extra.Version == null ? null : String(extra.Version),
      ecLevel: extra.ECLevel == null ? null : String(extra.ECLevel),
    };
  } catch {
    return { version: null, ecLevel: null };
  }
}
