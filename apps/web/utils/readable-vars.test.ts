import { describe, expect, it } from "vitest";

import { readableVars } from "./readable-vars";

describe("readableVars", () => {
  it("reads variables out as plain words", () => {
    expect(readableVars("2. Log out and log in again with vars.LOGIN_ID / vars.LOGIN_PASSWORD.")).toBe(
      "2. Log out and log in again with Login ID / Login Password.",
    );
  });

  it("keeps short acronyms in capitals", () => {
    expect(readableVars("Enter vars.otp_code and vars.API_BASE_URL")).toBe("Enter OTP Code and API Base URL");
  });

  it("leaves other text and empty values alone", () => {
    expect(readableVars("Open variables.json")).toBe("Open variables.json");
    expect(readableVars(null)).toBeNull();
  });
});
