import { describe, expect, it } from "vitest";

import { readPostmanEnvironment, skippedSummary, toVariableKey } from "./postman-environment";

const jwt = (exp: number) =>
  ["eyJhbGciOiJSUzI1NiJ9", btoa(JSON.stringify({ sub: "x", exp })).replace(/=+$/, ""), "c2ln"].join(".");

const now = new Date("2026-12-03T00:00:00Z");
const exported = (values: object[]) => JSON.stringify({ name: "UAT Billing", values, _postman_variable_scope: "environment" });

describe("reading a Postman environment", () => {
  it("turns its variables into the environment's, secrets kept secret, with the base URL they share", () => {
    const result = readPostmanEnvironment(
      exported([
        { key: "billing_service_qr_url", value: "https://api.example.com/uat/gwapi/qr/1.0.0", type: "default", enabled: true },
        { key: "client_endpoint_url_auth", value: "https://api.example.com/uat/", type: "default", enabled: true },
        { key: "client_authorization", value: "Y2xpZW50OnNlY3JldA==", type: "default", enabled: true },
        { key: "client_access_token", value: jwt(now.getTime() / 1000 - 3600), type: "any", enabled: true },
        { key: "apiKey", value: "k-123", type: "secret", enabled: true },
        { key: "customer_id", value: "", type: "any", enabled: true },
        { key: "old_url", value: "https://old.example.com", enabled: false },
      ]),
      now,
    );
    expect(result.name).toBe("UAT Billing");
    expect(result.variables).toEqual([
      { key: "BILLING_SERVICE_QR_URL", value: "https://api.example.com/uat/gwapi/qr/1.0.0", secret: false },
      { key: "CLIENT_ENDPOINT_URL_AUTH", value: "https://api.example.com/uat/", secret: false },
      { key: "CLIENT_AUTHORIZATION", value: "Y2xpZW50OnNlY3JldA==", secret: true },
      { key: "API_KEY", value: "k-123", secret: true },
    ]);
    expect(result.baseUrl).toBe("https://api.example.com/uat");
    expect(result.skipped).toEqual([
      { name: "client_access_token", reason: "expired" },
      { name: "customer_id", reason: "empty" },
      { name: "old_url", reason: "off" },
    ]);
    expect(skippedSummary(result.skipped)).toBe("1 empty, 1 expired token, 1 turned off");
    expect(skippedSummary([...result.skipped, { name: "payer", reason: "empty" }])).toBe("2 empty, 1 expired token, 1 turned off");
  });

  it("keeps a token that is still valid, as a secret", () => {
    const token = jwt(now.getTime() / 1000 + 3600);
    const { variables } = readPostmanEnvironment(exported([{ key: "access_token", value: token }]), now);
    expect(variables).toEqual([{ key: "ACCESS_TOKEN", value: token, secret: true }]);
  });

  it("offers no base URL when the URLs share none", () => {
    const { baseUrl } = readPostmanEnvironment(
      exported([
        { key: "a", value: "https://one.example.com" },
        { key: "b", value: "https://two.example.com" },
      ]),
    );
    expect(baseUrl).toBeNull();
  });

  it("reads a collection's variables too, and says plainly when a file is not an export", () => {
    const collection = JSON.stringify({ info: { name: "Billing API" }, variable: [{ key: "baseUrl", value: "https://api.example.com" }] });
    expect(readPostmanEnvironment(collection)).toMatchObject({
      name: "Billing API",
      baseUrl: "https://api.example.com",
      variables: [{ key: "BASE_URL", secret: false }],
    });
    expect(() => readPostmanEnvironment("not json")).toThrow("Not a Postman file");
    expect(() => readPostmanEnvironment("{}")).toThrow("No variables in this file");
  });

  it("names variables as scripts read them", () => {
    expect(toVariableKey("billing_service_qr_url")).toBe("BILLING_SERVICE_QR_URL");
    expect(toVariableKey("clientId")).toBe("CLIENT_ID");
    expect(toVariableKey("x-api-key")).toBe("X_API_KEY");
    expect(toVariableKey("2fa code")).toBe("_2FA_CODE");
  });
});
