import { describe, expect, it } from "vitest";

import { buildStoryboard, isStoryboardText, layoutStoryboard, readIaItems } from "./storyboard";

/** As utils/excel-document.ts stores an uploaded IA sheet. */
function ia(rows: Record<string, string>[]) {
  return [
    "## IA",
    "",
    "Columns: Level *, Item ID (auto), Parent ID (auto), Name *, Change Type *, Navigation Path *, Steps / User Actions & Expected Result / System Behavior *, Next Screen / Page / Dialog *",
    "",
    "### Module 1: Payments",
    ...rows.flatMap((row, index) => [
      "",
      `Row ${11 + index}:`,
      ...Object.entries(row).map(([label, value]) => {
        const [first, ...more] = value.split("\n");
        return [`- ${label}: ${first}`, ...more.map((line) => `  ${line}`)].join("\n");
      }),
    ]),
  ].join("\n");
}

const row = (level: string, id: string, parent: string, name: string, path: string, next: string, change = "New") => ({
  "Level *": level,
  "Item ID (auto)": id,
  "Parent ID (auto)": parent,
  "Name *": name,
  "Change Type *": change,
  "Navigation Path *": path,
  "Steps / User Actions & Expected Result / System Behavior *": "1. Do it\n→ It is done.",
  "Next Screen / Page / Dialog *": next,
});

const PAYMENTS = ia([
  row("Feature", "1.1", "1", "Payment History", "Home > Payments > Payment History", "Payment History", "Updated"),
  row("Sub-feature", "1.1.1", "1.1", "Search Payment", "Same as parent", "Same screen"),
  row("Sub-feature", "1.1.2", "1.1", "Date Filter", "Same as parent", "Filter panel → Payment History"),
  row("Feature", "1.2", "1", "Payment Details", "Home > Payments > Payment History > select a payment", "Payment Details"),
]);

describe("the IA storyboard", () => {
  it("reads the rows, their module and multi-line values", () => {
    expect(isStoryboardText(PAYMENTS)).toBe(true);
    expect(isStoryboardText("## Sheet1\n\n- Name: x")).toBe(false);
    const [first] = readIaItems(PAYMENTS);
    expect(first).toMatchObject({
      id: "1.1",
      parentId: "1",
      level: "Feature",
      name: "Payment History",
      change: "Updated",
      module: "Payments",
      steps: "1. Do it\n→ It is done.",
    });
  });

  it("makes a card per screen, with each item where its steps happen", () => {
    const board = buildStoryboard(PAYMENTS);
    expect(board.screens.map((s) => [s.name, s.itemIds, s.overlay])).toEqual([
      ["Home", [], false],
      ["Payments", [], false],
      ["Payment History", ["1.1", "1.1.1", "1.1.2", "1.2"], false],
      ["Filter panel", [], true],
      ["Payment Details", [], false],
    ]);
    expect(board.edges).toEqual([
      { from: "home", to: "payments", kind: "nav", labels: [] },
      { from: "payments", to: "payment history", kind: "nav", labels: [] },
      { from: "payment history", to: "filter panel", kind: "flow", labels: ["Date Filter"] },
      { from: "filter panel", to: "payment history", kind: "flow", labels: ["Date Filter"] },
      // The action in the path goes on the arrow it leads along.
      { from: "payment history", to: "payment details", kind: "flow", labels: ["select a payment"] },
    ]);
  });

  it("draws the same board from the spelled-out path and Stays on…", () => {
    const spelled = ia([
      row("Feature", "1.1", "1", "Payment History", "Home > Payments > Payment History", "Payment History", "Updated"),
      row("Sub-feature", "1.1.1", "1.1", "Search Payment", "Home > Payments > Payment History", "Stays on Payment History"),
      row("Sub-feature", "1.1.2", "1.1", "Date Filter", "Home > Payments > Payment History", "Filter panel → Payment History"),
      row("Feature", "1.2", "1", "Payment Details", "Home > Payments > Payment History > select a payment", "Payment Details"),
    ]);
    const board = buildStoryboard(spelled);
    const legacy = buildStoryboard(PAYMENTS);
    expect(board.screens.map((s) => [s.name, s.itemIds])).toEqual(legacy.screens.map((s) => [s.name, s.itemIds]));
    expect(board.edges).toEqual(legacy.edges);
  });

  it("puts a sub-feature where its parent lands", () => {
    const board = buildStoryboard(
      ia([
        row("Feature", "1.1", "1", "2FA Login", "Login", "OTP Verification"),
        row("Sub-feature", "1.1.1", "1.1", "Verify OTP", "Same as parent", "Dashboard (signed in)"),
      ]),
    );
    expect(board.screens.map((s) => [s.name, s.itemIds])).toEqual([
      ["Login", ["1.1"]],
      ["OTP Verification", ["1.1.1"]],
      ["Dashboard", []],
    ]);
  });

  it("puts an item without a path on the screen its Next Screen names", () => {
    const board = buildStoryboard(
      ia([
        row("Feature", "1.1", "1", "New Loan Application", "", "Stays on New Loan Application"),
        row("Sub-feature", "1.1.1", "1.1", "Branch dropdown", "", "Stays on New Loan Application"),
        row("Feature", "1.2", "1", "Schedule preview", "", "Stays on schedule preview"),
        row("Feature", "1.3", "1", "Saved schedule", "", ""),
        row("Feature", "1.4", "1", "Report", "", "Stays on the same screen"),
      ]),
    );
    expect(board.screens.map((s) => [s.name, s.itemIds])).toEqual([
      ["New Loan Application", ["1.1", "1.1.1"]],
      ["Schedule preview", ["1.2"]],
    ]);
    expect(board.edges).toEqual([]);
    expect(board.unplaced).toEqual(["1.3", "1.4"]);
  });

  it("lays screens out left to right, a round trip not pushing them on", () => {
    const board = buildStoryboard(PAYMENTS);
    const { placed, back } = layoutStoryboard(board);
    const column = (key: string) => placed.get(key)!.column;
    expect(["home", "payments", "payment history", "filter panel", "payment details"].map(column)).toEqual([
      0, 1, 2, 3, 3,
    ]);
    expect([...back]).toEqual(["filter panel\u0000payment history"]);
  });

  it("draws compact cards the same height, leaving the feature rows out", () => {
    const board = buildStoryboard(PAYMENTS);
    const detailed = layoutStoryboard(board);
    const compact = layoutStoryboard(board, { compact: true });
    const heights = new Set([...compact.placed.values()].map((card) => card.height));
    expect(heights.size).toBe(1);
    expect(compact.height).toBeLessThan(detailed.height);
    expect([...compact.placed.values()].map((card) => card.column)).toEqual(
      [...detailed.placed.values()].map((card) => card.column),
    );
  });
});
