import { describe, expect, it } from "vitest";
import type { RunEnvironmentDto } from "@wetestcase/dto";

import { missingVariables } from "./environment-variables";

const env = (name: string, keys: [string, boolean, "WEB" | "ADMIN" | "API" | null][]): RunEnvironmentDto => ({
  id: name,
  name,
  webBaseUrl: null,
  apiBaseUrl: null,
  adminBaseUrl: null,
  startPath: null,
  adminStartPath: null,
  isDefault: false,
  variables: keys.map(([key, secret, group]) => ({ key, secret, group, value: null, empty: false })),
});

describe("missingVariables", () => {
  it("lists what other environments have and this one lacks, once, with where it was found", () => {
    const sit = env("SIT", [["LOGIN_ID", false, "WEB"], ["ADMIN_PASSWORD", true, "ADMIN"]]);
    const pro = env("PRO", [["ADMIN_PASSWORD", true, "ADMIN"], ["CLIENT_ID", true, "API"]]);
    expect(missingVariables([{ key: "LOGIN_ID" }], [sit, pro])).toEqual([
      { key: "ADMIN_PASSWORD", secret: true, group: "ADMIN", from: "SIT" },
      { key: "CLIENT_ID", secret: true, group: "API", from: "PRO" },
    ]);
  });

  it("is empty when nothing is missing", () => {
    expect(missingVariables([{ key: "A" }], [env("SIT", [["A", false, null]])])).toEqual([]);
  });
});
