import { describe, expect, it } from "vitest";

import { toRole } from "./constants";
import * as can from "./permissions";

/** The README's role table, row by row: [Admin, PO, QA, Developer]. */
const TABLE: [keyof typeof can, [boolean, boolean, boolean, boolean]][] = [
  ["canViewTestData", [true, true, true, true]],
  ["canExportReports", [true, true, true, true]],
  ["canComment", [true, true, true, true]],
  ["canManageProjects", [true, true, true, false]],
  ["canManageTestCases", [true, true, true, false]],
  ["canExecuteTests", [true, true, true, false]],
  ["canMarkRetesting", [true, true, true, false]],
  ["canSetFixStatus", [true, true, false, true]],
  ["canAskPo", [true, true, true, false]],
  ["canAnswerPo", [true, true, false, false]],
  ["canVerifyRequirements", [true, true, false, false]],
  ["canAcceptDrafts", [true, true, false, false]],
  ["canManageUsers", [true, false, false, false]],
];

describe("toRole", () => {
  it("gives an unknown role the least access", () => {
    expect(toRole("SUPERVISOR")).toBe("DEVELOPER");
    expect(toRole(null)).toBe("DEVELOPER");
    expect(toRole("PO")).toBe("PO");
  });
});

describe("permissions", () => {
  it.each(TABLE)("%s", (name, [admin, po, qa, developer]) => {
    const check = can[name] as (role: string) => boolean;
    expect([check("ADMIN"), check("PO"), check("QA"), check("DEVELOPER")]).toEqual([admin, po, qa, developer]);
  });

  it("grants nothing to a missing or unknown role", () => {
    for (const [name] of TABLE) {
      const check = can[name] as (role: string | null | undefined) => boolean;
      expect(check(undefined)).toBe(false);
      expect(check(null)).toBe(false);
      expect(check("admin")).toBe(false);
    }
  });
});
