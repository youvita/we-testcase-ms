import { crc16 } from "@/utils/khqr";

/** A valid KHQR with a Khmer merchant name, expiring in December 2027. */
export const VALID =
  "00020101021229600009khqr@ppcb011397000020881150226Phnom Penh Commercial Bank520459995303840540582.625802KH5908ញ៉ ដារ៉ា6010PHNOM PENH62280124000139202612230000114001993400131797998168082011318295341680826304EF62";
export const NOW = new Date("2026-12-23");
export const BOM = [0xef, 0xbb, 0xbf];

export const utf8 = (text: string) => new TextEncoder().encode(text);

/** The payload with its last 4 characters replaced by the right CRC. */
export function withCrc(text: string): string {
  const body = text.slice(0, -4);
  return body + crc16(utf8(body));
}
