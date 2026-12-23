import { describe, expect, it } from "vitest";

import type { RunEnvironmentDto } from "@wetestcase/dto";

import { environmentsFile, environmentsFileName, readEnvironmentsFile } from "./environment-file";

const PRO: RunEnvironmentDto = {
  id: "env1",
  name: "PRO",
  isDefault: true,
  webBaseUrl: "https://example.com",
  apiBaseUrl: null,
  adminBaseUrl: null,
  startPath: "/sign-in",
  adminStartPath: null,
  variables: [
    { key: "USER_EMAIL", value: "qa@example.com", secret: false, group: null, empty: false },
    { key: "USER_PASS", value: null, secret: true, group: "WEB", empty: false },
  ],
};

describe("environments file", () => {
  it("reads back what was exported, secrets without a value", () => {
    const file = readEnvironmentsFile(JSON.stringify(environmentsFile([PRO])));
    expect(file.defaultEnvironmentName).toBe("PRO");
    expect(file.environments[0]).toMatchObject({
      name: "PRO",
      webBaseUrl: "https://example.com",
      startPath: "/sign-in",
      variables: [
        { key: "USER_EMAIL", value: "qa@example.com", secret: false, group: null },
        { key: "USER_PASS", value: null, secret: true, group: "WEB" },
      ],
    });
  });

  it("refuses other files, and says which environment is wrong", () => {
    expect(() => readEnvironmentsFile("nope")).toThrow("not an environments file");
    expect(() => readEnvironmentsFile('{"values":[]}')).toThrow("not an environments file");
    const bad = environmentsFile([PRO, { ...PRO, name: "UAT", webBaseUrl: "example.com" }]);
    expect(() => readEnvironmentsFile(JSON.stringify(bad))).toThrow("Environment 2 in the file: Use a full http");
  });

  it("names the file after the project and day", () => {
    expect(environmentsFileName("WeLoans / 365", new Date(2026, 11, 3))).toBe("WeLoans-365-environments-2026-12-03.json");
  });
});
