import QRCode from "qrcode";

import type { DecodedQr } from "./qr-decode";

/**
 * The QR drawn again, sharp, as a PNG data URL. Made from the bytes, not the
 * text, so what a phone scans is what was uploaded: a hidden BOM included.
 */
export function drawQr({ bytes, ecLevel }: Pick<DecodedQr, "bytes" | "ecLevel">): Promise<string> {
  const level = (["L", "M", "Q", "H"] as const).find((one) => one === ecLevel) ?? "M";
  return QRCode.toDataURL([{ data: bytes, mode: "byte" }], { errorCorrectionLevel: level, margin: 4, scale: 8 });
}
