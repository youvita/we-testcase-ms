import { describe, expect, it } from "vitest";

import { suggestCaseVariables } from "./case-variables";

const base = { preconditions: null, steps: null, expectedResult: null, platform: "WEB" as const, site: "WEB" as const };

describe("the variables a test case needs", () => {
  it("asks for a test account when the case signs in, on the case's own site", () => {
    expect(
      suggestCaseVariables({ ...base, title: "Block a disabled account", steps: "1. Attempt to sign in with the disabled account" }),
    ).toEqual([
      expect.objectContaining({ key: "LOGIN_ID", secret: false, group: "WEB" }),
      expect.objectContaining({ key: "LOGIN_PASSWORD", secret: true, group: "WEB" }),
    ]);
    expect(suggestCaseVariables({ ...base, site: "ADMIN", title: "Admin logs in" })[0]!.group).toBe("ADMIN");
  });

  it("adds what the project's scripts already read, secrets kept secret, once each", () => {
    const scripts = [
      "await page.fill('#id', vars.LOGIN_ID); await page.fill('#pw', vars.LOGIN_PASSWORD);",
      "await page.fill('#c', vars.CUSTOMER_NO); headers: { t: vars.ACCESS_TOKEN }",
    ];
    expect(suggestCaseVariables({ ...base, title: "Log in" }, scripts).map((v) => [v.key, v.secret, v.group])).toEqual([
      ["LOGIN_ID", false, "WEB"],
      ["LOGIN_PASSWORD", true, "WEB"],
      ["CUSTOMER_NO", false, null],
      ["ACCESS_TOKEN", true, null],
    ]);
  });

  it("asks for an API key when an API case uses one, and nothing for a case that needs nothing", () => {
    expect(
      suggestCaseVariables({ ...base, platform: "API", title: "List bills", steps: "Call GET /bills with the API key" }),
    ).toEqual([expect.objectContaining({ key: "API_KEY", secret: true, group: "API" })]);
    expect(suggestCaseVariables({ ...base, title: "The home page shows the logo" })).toEqual([]);
  });
});
