import { describe, expect, it } from "vitest";

import { findQrPayloads } from "./qr-payload";

const KHQR =
  "00020101021229180014abaakhppxxx@abaa52045999530311654031005802KH5910Coffee Shop6010Phnom Penh63041A2B";

describe("findQrPayloads", () => {
  it("finds a QR text under a qr-named field in pretty JSON", () => {
    const body = JSON.stringify({ code: "000", data: { qrString: KHQR, md5: "abc123abc123abc123abc1" } }, null, 2);
    expect(findQrPayloads(body)).toEqual([{ label: "qrString", value: KHQR }]);
  });

  it("finds an EMV QR whatever the field is called", () => {
    const body = JSON.stringify({ data: { payload: KHQR } }, null, 2);
    expect(findQrPayloads(body)).toEqual([{ label: "payload", value: KHQR }]);
  });

  it("takes a plain-text body that is itself a QR", () => {
    expect(findQrPayloads(`${KHQR}\n`)).toEqual([{ label: "Response", value: KHQR }]);
  });

  it("skips a QR's id, type, expiry and image fields", () => {
    const body = JSON.stringify(
      {
        qrId: "6f1c1f9e-0b55-4a77-9a55-2f7c2f6b1f0e",
        qrType: "KHQR_DYNAMIC_MERCHANT",
        qrExpiredAt: "2026-12-04T10:00:00.000Z",
        qrImageUrl: "https://cdn.example.com/qr/123.png",
        qrCode: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA",
      },
      null,
      2,
    );
    expect(findQrPayloads(body)).toEqual([]);
  });

  it("skips a QR text the recording cut off", () => {
    const body = `{\n  "qrCode": "${KHQR.slice(0, 40)}\n… (120 more characters)`;
    expect(findQrPayloads(body)).toEqual([]);
  });

  it("lists the same QR once", () => {
    const body = JSON.stringify({ qr: KHQR, data: { qrCode: KHQR } }, null, 2);
    expect(findQrPayloads(body)).toHaveLength(1);
  });

  it("finds nothing in an ordinary response", () => {
    expect(findQrPayloads(JSON.stringify({ id: 1, name: "Customer" }))).toEqual([]);
    expect(findQrPayloads(null)).toEqual([]);
  });
});
