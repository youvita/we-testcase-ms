import { describe, expect, it } from "vitest";

import { compareDrafts } from "./draft-order";

const draft = (
  moduleName: string,
  prefix: string,
  createdAt: string,
  tcIdPrefix: string | null = null,
) => ({
  moduleName,
  tcIdPrefix,
  defaultTcIdPrefix: prefix,
  createdAt,
});

describe("compareDrafts", () => {
  it("orders by module, then TC ID naturally, then as written", () => {
    const drafts = [
      draft("2FA / OTP", "1.6", "2026-12-18T10:00:05Z"),
      draft("2FA / OTP", "1.6.4", "2026-12-18T10:00:01Z"),
      draft("2FA / OTP", "1.6.10", "2026-12-18T10:00:00Z"),
      draft("2FA / OTP", "1.6.1", "2026-12-18T10:00:03Z"),
      draft("2FA / OTP", "1.6", "2026-12-18T10:00:02Z"),
      draft("Admin login", "1.5", "2026-12-18T09:00:00Z"),
      draft("2FA / OTP", "1.6.2", "2026-12-18T10:00:04Z", "1.6.9"),
    ];
    expect(
      drafts
        .sort(compareDrafts)
        .map((d) => [
          d.tcIdPrefix ?? d.defaultTcIdPrefix,
          d.createdAt.slice(-3, -1),
        ]),
    ).toEqual([
      ["1.6", "02"],
      ["1.6", "05"],
      ["1.6.1", "03"],
      ["1.6.4", "01"],
      ["1.6.9", "04"],
      ["1.6.10", "00"],
      ["1.5", "00"],
    ]);
  });
});
