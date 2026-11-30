import { describe, expect, it } from "vitest";

import { similarModules } from "./module-names";

describe("similarModules", () => {
  const existing = ["Login", "Billing", "User Settings", "Reports"];

  it("finds an existing module sharing a word with the new name", () => {
    expect(similarModules("Login & Security", existing)).toEqual(["Login"]);
    expect(similarModules("Billing History", existing)).toEqual(["Billing"]);
  });

  it("finds the same name in other letter case", () => {
    expect(similarModules("login", existing)).toEqual(["Login"]);
  });

  it("ignores words that do not tell modules apart", () => {
    expect(similarModules("Payment Settings", existing)).toEqual([]);
    expect(similarModules("Dashboard", existing)).toEqual([]);
  });
});
