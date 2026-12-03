import { describe, expect, it } from "vitest";
import type { ApiCall } from "@wetestcase/dto";

import { ACTUAL_RESULT_MAX, apiActualResult, describeApiCalls } from "./api-call-result";

const call = (overrides: Partial<ApiCall>): ApiCall => ({
  method: "POST",
  url: "https://api.example.com/uat/oauth2/token",
  status: 200,
  statusText: "OK",
  durationMs: 120,
  requestBody: null,
  responseType: "application/json",
  responseBody: null,
  ...overrides,
});

const token = call({
  requestBody: "grant_type=client_credentials&client_secret=abc123",
  responseBody: JSON.stringify({ access_token: "eyJ.secret.sig", token_type: "Bearer", expires_in: 3600 }, null, 2),
});
const generate = call({
  url: "https://api.example.com/uat/qr-service/generate-qr/static?x=1",
  requestBody: JSON.stringify({ qrType: "STATIC", billRefId: "KBPB0002" }, null, 2),
  responseBody: JSON.stringify({ code: "000", data: { displayValue: "KBPB KBPB0002" } }, null, 2),
});

describe("an API case's actual result", () => {
  it("gives each call's request and response, credentials hidden", () => {
    expect(describeApiCalls([token, generate])).toBe(
      [
        "1. POST /uat/oauth2/token → 200 OK",
        "Request:",
        "grant_type=client_credentials&client_secret=••••••",
        "Response:",
        '{\n  "access_token": "••••••",\n  "token_type": "Bearer",\n  "expires_in": 3600\n}',
        "",
        "2. POST /uat/qr-service/generate-qr/static?x=1 → 200 OK",
        "Request:",
        '{\n  "qrType": "STATIC",\n  "billRefId": "KBPB0002"\n}',
        "Response:",
        '{\n  "code": "000",\n  "data": {\n    "displayValue": "KBPB KBPB0002"\n  }\n}',
      ].join("\n"),
    );
    expect(describeApiCalls([])).toBeNull();
  });

  it("stays within what an actual result may hold, on one line and then cut short", () => {
    const big = call({ responseBody: JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `Item ${i}` })) }) });
    const text = describeApiCalls([token, big])!;
    expect(text.length).toBeLessThanOrEqual(ACTUAL_RESULT_MAX);
    expect(text).toContain("1. POST /uat/oauth2/token → 200 OK");
    expect(text).toContain("2. POST");
    expect(text).toContain("…");
    expect(text).not.toContain("eyJ.secret.sig");
  });

  it("says a call had no answer, and leaves the rest of many calls to the run page", () => {
    const calls = Array.from({ length: 10 }, () => call({ status: null, statusText: "" }));
    const text = describeApiCalls(calls)!;
    expect(text).toContain("1. POST /uat/oauth2/token → no response\nRequest: (no body)\nResponse: (no body)");
    expect(text).toContain("… and 2 more calls on the run page.");
  });

  it("puts a failure in plain words first, then the calls", () => {
    const text = apiActualResult([generate], "Step 2: displayValue was empty.")!;
    expect(text.startsWith("Step 2: displayValue was empty.\n\nPOST /uat/qr-service")).toBe(true);
    expect(apiActualResult([], "It failed.")).toBe("It failed.");
    expect(apiActualResult([], null)).toBeNull();
  });
});
