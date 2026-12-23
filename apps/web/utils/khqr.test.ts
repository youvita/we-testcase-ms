import { describe, expect, it } from "vitest";

import { crc16, validateKhqr, type CheckId, type ValidationResult } from "./khqr";
import { BOM, NOW, VALID, utf8, withCrc } from "@/test/khqr";

const check = (result: ValidationResult, id: CheckId) => result.checks.find((c) => c.id === id)!;
const validate = (text: string, now = NOW) => validateKhqr(utf8(text), now);

describe("validateKhqr", () => {
  it("accepts a valid KHQR with a Khmer name", () => {
    const result = validate(VALID);
    expect(result.checks.filter((c) => c.status !== "PASS")).toEqual([]);
    expect(result).toMatchObject({
      status: "VALID",
      problem: null,
      details: {
        merchantName: "ញ៉ ដារ៉ា",
        city: "PHNOM PENH",
        bankAccountId: "khqr@ppcb",
        accountNumber: "9700002088115",
        bankName: "Phnom Penh Commercial Bank",
        amount: "82.62",
        currency: "USD",
        createdAt: 1797998168082,
        expiresAt: 1829534168082,
      },
      technical: { byteCount: 224, characterCount: 210, hasBom: false, crc: { declared: "EF62", calculated: "EF62" } },
    });
    expect(result.technical.tlv.find((n) => n.tag === "62")!.children).toHaveLength(1);
  });

  it("blames the BOM, and shows the CRC with and without it", () => {
    const result = validateKhqr(new Uint8Array([...BOM, ...utf8(VALID)]), NOW);
    expect(result.status).toBe("INVALID");
    expect(result.problem!.id).toBe("bom");
    expect(check(result, "start")).toMatchObject({ status: "FAIL", reason: expect.stringContaining("BOM") });
    expect(check(result, "tlv").status).toBe("PASS");
    expect(check(result, "crc").reason).toMatch(/20D9.*EF62/);
    expect(result.technical).toMatchObject({
      byteCount: 227,
      firstBytesHex: expect.stringMatching(/^EF BB BF 30 30/),
      crc: { calculated: "20D9", calculatedWithoutBom: "EF62" },
    });
    expect(result.technical.payload.charCodeAt(0)).toBe(0xfeff);
  });

  it("finds an amount changed without a new CRC", () => {
    const result = validate(VALID.replace("540582.62", "540592.62"));
    expect(result.status).toBe("INVALID");
    expect(result.checks.filter((c) => c.status === "FAIL").map((c) => c.id)).toEqual(["crc"]);
  });

  it("finds a name's length counted in bytes, even with a matching CRC", () => {
    // 22 characters from the name reach exactly the end of tag 60, so nothing looks out of place.
    for (const text of [VALID.replace("5908", "5922"), withCrc(VALID.replace("5908", "5922"))]) {
      const result = validate(text);
      expect(result.problem).toMatchObject({ id: "tlv", reason: expect.stringContaining("in bytes") });
      expect(result.problem!.fix).toContain("5908");
    }
  });

  it("finds an expired QR", () => {
    const result = validate(VALID, new Date("2028-01-01"));
    expect(result).toMatchObject({ status: "INVALID", problem: { id: "expiry" } });
  });

  it("finds broken structure, outside and inside a tag", () => {
    expect(check(validate(VALID.replace("5910", "59XX").replace("5908", "59XX")), "tlv").reason).toContain("2 digits");
    expect(check(validate(withCrc(VALID.replace("0009khqr", "0019khqr"))), "tlv").reason).toContain("Inside tag 29");
    expect(check(validate(VALID.slice(0, 60)), "tlv").reason).toContain("only");
    expect(validate("").status).toBe("INVALID");
  });

  it("finds missing tags, wrong currency, amount and expiry", () => {
    const missing = withCrc(VALID.replace("6010PHNOM PENH", ""));
    expect(check(validate(missing), "required").reason).toContain("60 (City)");
    expect(check(validate(withCrc(VALID.replace("5303840", "5303764"))), "currency").status).toBe("FAIL");
    expect(validate(withCrc(VALID.replace("5303840", "5303116"))).details.currency).toBe("KHR");
    for (const bad of ["00.00", "-1.00", "1,000", "1e100"]) {
      expect(check(validate(withCrc(VALID.replace("82.62", bad))), "amount").status).toBe("FAIL");
    }
    expect(validate(withCrc(VALID.replace("540582.62", ""))).status).toBe("VALID");
    const seconds = withCrc(VALID.replace("99340013", "99310013").replace("01131829534168082", "01101829534168"));
    expect(check(validate(seconds), "expiry").reason).toContain("seconds");
    expect(validate(withCrc(VALID.replace("99340013179799816808201131829534168082", ""))).status).toBe("VALID");
  });

  it("only warns where the rule is uncertain", () => {
    const lower = validate(VALID.replace("EF62", "ef62"));
    expect(lower).toMatchObject({ status: "VALID_WITH_WARNINGS", problem: { id: "crc" } });
    const emoji = validate(withCrc(VALID.replace("5908ញ៉ ដារ៉ា", "5904Tea🍵")));
    expect(emoji).toMatchObject({ status: "VALID_WITH_WARNINGS", problem: { id: "tlv" } });
  });

  it("finds invalid UTF-8, a CRC that is not last, and other QRs", () => {
    const bytes = utf8(VALID);
    bytes[bytes.indexOf(0xe1)] = 0xff;
    expect(check(validateKhqr(bytes, NOW), "utf8").status).toBe("FAIL");
    expect(check(validate(`${VALID}6103123`), "crc").reason).toContain("not the last");
    expect(check(validate(`${VALID}\n`), "tlv").status).toBe("FAIL");
    expect(validate("https://example.com").problem!.id).toBe("start");
  });

  it("calculates CRC-16/CCITT-FALSE", () => {
    expect(crc16(utf8("123456789"))).toBe("29B1");
  });
});
