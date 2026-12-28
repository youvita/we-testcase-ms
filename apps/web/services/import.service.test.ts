import { describe, expect, it } from "vitest";

import { workbook } from "@/test/workbook";

import { parseWorkbook } from "./import.service";

const HEADER = ["TC ID", "Module", "Test Case", "Steps", "Expected Result", "Priority"];

describe("parseWorkbook", () => {
  it("skips a title row above the real headings", () => {
    const parsed = parseWorkbook(
      workbook({
        Cases: [
          ["ACME Sprint 12 — Regression"],
          HEADER,
          ["TC-001", "Login", "Valid sign-in", "1. Enter\n2. Submit", "Home page", "P0"],
        ],
      }),
    );
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      row: 3,
      tcId: "TC-001",
      module: "Login",
      title: "Valid sign-in",
      steps: "1. Enter\n2. Submit",
      priority: "CRITICAL",
    });
  });

  it("skips the header row where a sheet repeats it, and section rows", () => {
    const parsed = parseWorkbook(
      workbook({
        Cases: [
          HEADER,
          ["Normal"],
          ["TC-1", "Login", "Sign in", "", "", ""],
          HEADER,
          ["TC-2", "Login", "Wrong password", "", "", ""],
        ],
      }),
    );
    expect(parsed.rows.map((r) => r.tcId)).toEqual(["TC-1", "TC-2"]);
  });

  it("takes the cases under an Abnormal section as negative ones, unless the row says otherwise", () => {
    const header = ["No", "Test Case ID", "Test Activity", "Test Scenario", "Test Case Description"];
    const parsed = parseWorkbook(
      workbook({
        Cases: [
          ["I . Normal Test Case"],
          header,
          ["Access Token Normal Test Case"],
          [1, "Nb-1", "Access Token", "Valid credentials", "Gets a token"],
          ["II. Abnormal Test Case"],
          header,
          ["Access Token Abnormal Test Case"],
          [2, "Ab-1", "Access Token", "Wrong secret", "Is refused"],
        ],
      }),
    );
    expect(parsed.rows.map((r) => [r.tcId, r.testType, r.polarity, r.title, r.preconditions])).toEqual([
      ["Nb-1", "FUNCTIONAL", null, "Valid credentials", "Gets a token"],
      ["Ab-1", "FUNCTIONAL", "NEGATIVE", "Wrong secret", "Is refused"],
    ]);
  });

  it("prefers the sheet that has a title column over an instructions tab", () => {
    const parsed = parseWorkbook(
      workbook({
        Info: [["How to fill this in"], ["ID", "Notes"]],
        Cases: [HEADER, ["TC-1", "Login", "Sign in", "", "", ""]],
      }),
    );
    expect(parsed.sheetName).toBe("Cases");
  });

  it("counts blank rows, names rows without an ID, and rejects rows without a title", () => {
    const parsed = parseWorkbook(
      workbook({
        Cases: [
          HEADER,
          ["TC-1", "Login", "Sign in", "", "", ""],
          ["", "", "", "", "", ""],
          ["", "Login", "No ID here", "", "", ""],
          ["TC-3", "Login", "", "Steps but no title", "", ""],
        ],
      }),
    );
    expect(parsed.rows.map((r) => r.tcId)).toEqual(["TC-1", "ROW-4"]);
    expect(parsed.errors.map((e) => e.row)).toEqual([4, 5]);
    expect(parsed.errors[1]!.reason).toMatch(/No test case description/);
  });

  it("puts rows without a module under Unassigned", () => {
    const parsed = parseWorkbook(workbook({ Cases: [["Title"], ["Only a title"]] }));
    expect(parsed.rows[0]).toMatchObject({ module: "Unassigned", tcId: "ROW-2" });
  });

  it("reads an old 'API' test type as the API platform", () => {
    const parsed = parseWorkbook(
      workbook({ Cases: [["TC ID", "Title", "Test Type"], ["A-1", "GET /users", "API"]] }),
    );
    expect(parsed.rows[0]!.platform).toBe("API");
  });

  it("reads Pos / Neg, or a Test Type that says Negative", () => {
    const parsed = parseWorkbook(
      workbook({
        Cases: [
          ["TC ID", "Title", "Test Type", "Pos / Neg"],
          ["A-1", "Wrong password", "Negative", ""],
          ["A-2", "No access", "Security", "Negative"],
          ["A-3", "Sign in", "Functional", "Positive"],
          ["A-4", "Sign out", "Functional", ""],
        ],
      }),
    );
    expect(parsed.rows.map((r) => [r.testType, r.polarity])).toEqual([
      ["FUNCTIONAL", "NEGATIVE"],
      ["SECURITY", "NEGATIVE"],
      ["FUNCTIONAL", "POSITIVE"],
      ["FUNCTIONAL", null],
    ]);
  });

  it("refuses a sheet with no recognisable header", () => {
    expect(() => parseWorkbook(workbook({ Sheet1: [["foo", "bar"], ["1", "2"]] }))).toThrow(
      /Could not find a header row/,
    );
  });

  it("refuses something that is not a spreadsheet", () => {
    expect(() => parseWorkbook(Buffer.from([0x00, 0x01, 0x02, 0xff]))).toThrow();
  });
});
