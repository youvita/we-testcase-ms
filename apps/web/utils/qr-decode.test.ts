import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import QRCode from "qrcode";
import { beforeAll, describe, expect, it } from "vitest";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

import { BOM, NOW, VALID, utf8 } from "@/test/khqr";

import { validateKhqr } from "./khqr";
import { findQr, type PixelSource } from "./qr-decode";
import { drawQr } from "./qr-image";

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve("zxing-wasm/reader/zxing_reader.wasm"));
  const wasmBinary = wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer;
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
});

type Placed = { bytes: Uint8Array; x: number; y: number; module: number; logo?: boolean };

/** A white picture with QRs on it; enlarging repeats pixels. */
function picture(width: number, height: number, qrs: Placed[]): PixelSource {
  const gray = new Uint8Array(width * height).fill(255);
  for (const { bytes, x, y, module, logo } of qrs) {
    const { modules } = QRCode.create([{ data: bytes, mode: "byte" }], { errorCorrectionLevel: logo ? "H" : "M" });
    const middle = modules.size / 2;
    for (let row = 0; row < modules.size * module; row += 1) {
      for (let col = 0; col < modules.size * module; col += 1) {
        const [r, c] = [Math.floor(row / module), Math.floor(col / module)];
        const covered = logo && Math.abs(r - middle) < modules.size * 0.1 && Math.abs(c - middle) < modules.size * 0.1;
        if (modules.get(r, c) && !covered) gray[(y + row) * width + x + col] = 0;
      }
    }
  }
  return {
    width,
    height,
    region(left, top, w, h, scale) {
      const data = new Uint8ClampedArray(w * scale * h * scale * 4).fill(255);
      for (let row = 0; row < h * scale; row += 1) {
        for (let col = 0; col < w * scale; col += 1) {
          const value = gray[(top + Math.floor(row / scale)) * width + left + Math.floor(col / scale)]!;
          data.fill(value, (row * w * scale + col) * 4, (row * w * scale + col) * 4 + 3);
        }
      }
      return { data, width: w * scale, height: h * scale };
    },
  };
}

const bytes = utf8(VALID);
const withBom = new Uint8Array([...BOM, ...bytes]);

describe("a QR picture, decoded and checked", () => {
  it("is valid without a BOM", async () => {
    const outcome = await findQr(picture(400, 400, [{ bytes, x: 40, y: 40, module: 4 }]));
    if (outcome.kind !== "found") throw new Error(outcome.kind);
    expect(outcome.qr.bytes).toEqual(bytes);
    expect(outcome.qr).toMatchObject({ ecLevel: "M", version: expect.stringMatching(/^\d+$/), scale: 1 });
    expect(validateKhqr(outcome.qr.bytes, NOW).status).toBe("VALID");
  });

  it("keeps the BOM, and is invalid for it", async () => {
    const outcome = await findQr(picture(400, 400, [{ bytes: withBom, x: 40, y: 40, module: 4 }]));
    if (outcome.kind !== "found") throw new Error(outcome.kind);
    expect(outcome.qr.bytes).toEqual(withBom);
    expect(validateKhqr(outcome.qr.bytes, NOW)).toMatchObject({ status: "INVALID", problem: { id: "bom" } });
  });

  it("reads one with a logo in the middle", async () => {
    const outcome = await findQr(picture(500, 500, [{ bytes, x: 40, y: 40, module: 4, logo: true }]));
    expect(outcome).toMatchObject({ kind: "found", qr: { bytes } });
  });

  it("tries again enlarged, in overlapping tiles, and counts a QR in two tiles once", async () => {
    // The decoder reads even 1 pixel per module, so have the first try see nothing.
    for (const x of [20, 1300, 2320]) {
      const source = picture(2400, 300, [{ bytes, x, y: 200, module: 1 }]);
      const blank = picture(2400, 300, []);
      const outcome = await findQr({ ...source, region: (...at) => (at[4] === 1 ? blank : source).region(...at) });
      expect(outcome).toMatchObject({ kind: "found", qr: { bytes, scale: 2 } });
    }
  });

  it("is drawn again with the same bytes, a BOM included", async () => {
    for (const [content, ecLevel] of [[bytes, "M"], [withBom, "H"]] as const) {
      const url = await drawQr({ bytes: content, ecLevel });
      const [read] = await readBarcodes(new Uint8Array(Buffer.from(url.split(",")[1]!, "base64")));
      expect(new Uint8Array(read!.bytes)).toEqual(content);
      expect(JSON.parse(read!.extra)).toMatchObject({ ECLevel: ecLevel });
    }
  });

  it("says when there is none, or several", async () => {
    expect(await findQr(picture(300, 300, []))).toEqual({ kind: "none" });
    const two = picture(800, 400, [
      { bytes, x: 40, y: 40, module: 4 },
      { bytes, x: 440, y: 40, module: 4 },
    ]);
    expect(await findQr(two)).toEqual({ kind: "several" });
  });
});
