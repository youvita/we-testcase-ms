import { describe, expect, it } from "vitest";

import type { IaItemDto } from "@wetestcase/dto";

import { buildStoryboard, isStoryboardText, readIaItems } from "./storyboard";
import {
  applyIaDecisions,
  compareCodes,
  diffIa,
  iaPath,
  iaRequirements,
  levelFromText,
  moveIaItem,
  nextChildCode,
  normalizeIa,
  canonicalChangeType,
  countChanges,
  fillChangeTypes,
  removedIaCodes,
  renderIaText,
  type RawIaItem,
} from "./ia-tree";

const raw = (level: RawIaItem["level"], name: string, extra: Partial<RawIaItem> = {}): RawIaItem => ({
  level,
  name,
  ...extra,
});

const payments = normalizeIa([
  raw("MODULE", "Payments", { code: "1" }),
  raw("FEATURE", "Payment History", {
    code: "1.1",
    navigationPath: "Home > Payments > Payment History",
    steps: "1. Tap Filter\n2. Pick dates\n3. Tap Apply -> only records in the range are listed",
    nextScreen: "Payment History",
    rules: "No records: show the empty state",
  }),
  raw("SUB_FEATURE", "Export", { code: "1.1.1", navigationPath: "Same as parent", nextScreen: "Export dialog" }),
  raw("FEATURE", "Payment Details", { code: "1.2", navigationPath: "Home > Payments > Payment History > select a payment", nextScreen: "Payment Details" }),
  raw("MODULE", "Login", { code: "2" }),
  raw("FEATURE", "Sign in", { code: "2.1", navigationPath: "Login", nextScreen: "Home" }),
]);

const byCode = (items: IaItemDto[], code: string) => items.find((item) => item.code === code)!;

describe("levelFromText", () => {
  it("reads the template's level names", () => {
    expect(levelFromText("Module")).toBe("MODULE");
    expect(levelFromText("Sub-feature")).toBe("SUB_FEATURE");
    expect(levelFromText("Sub-feature L2")).toBe("SUB_FEATURE_L2");
    expect(levelFromText("SUB_FEATURE_L2")).toBe("SUB_FEATURE_L2");
    expect(levelFromText("Epic")).toBeNull();
  });
});

describe("compareCodes", () => {
  it("puts a parent before its children and numbers in numeric order", () => {
    expect(["2", "1.10", "1.2", "1", "10", "1.2.1"].sort(compareCodes)).toEqual(["1", "1.2", "1.2.1", "1.10", "2", "10"]);
  });
});

describe("normalizeIa", () => {
  it("keeps codes that fit and links each item to its parent", () => {
    expect(payments.map((item) => [item.code, item.parentCode])).toEqual([
      ["1", null],
      ["1.1", "1"],
      ["1.1.1", "1.1"],
      ["1.2", "1"],
      ["2", null],
      ["2.1", "2"],
    ]);
  });

  it("numbers items with no code from the row above, as the template does", () => {
    const items = normalizeIa([
      raw("MODULE", "Payments"),
      raw("FEATURE", "History"),
      raw("SUB_FEATURE", "Export"),
      raw("FEATURE", "Details"),
      raw("MODULE", "Login"),
      raw("FEATURE", "Sign in"),
    ]);
    expect(items.map((item) => item.code)).toEqual(["1", "1.1", "1.1.1", "1.2", "2", "2.1"]);
  });

  it("gives a clashing or misplaced code the next free number, and moves its children with it", () => {
    const items = normalizeIa([
      raw("MODULE", "Payments", { code: "1" }),
      raw("FEATURE", "History", { code: "1.1" }),
      raw("FEATURE", "Refunds", { code: "1.1" }),
      raw("SUB_FEATURE", "Refund form", { code: "1.1.1", parentCode: "1.1" }),
      raw("FEATURE", "Wrong place", { code: "7.3", parentCode: "1" }),
    ]);
    expect(items.map((item) => [item.code, item.name])).toEqual([
      ["1", "Payments"],
      ["1.1", "History"],
      // Under the row above it: the second "1.1", now 1.2.
      ["1.2", "Refunds"],
      ["1.2.1", "Refund form"],
      ["1.3", "Wrong place"],
    ]);
  });

  it("never gives a new item a code that was used before", () => {
    const items = normalizeIa(
      [raw("MODULE", "Payments", { code: "1" }), raw("FEATURE", "Brand new", { code: "1.2" })],
      { keep: ["1", "1.1"], reserved: ["1.2", "1.3"] },
    );
    expect(byCode(items, "1.4").name).toBe("Brand new");
  });

  it("keeps a code the current IA has even when it is also reserved", () => {
    const items = normalizeIa([raw("MODULE", "Payments", { code: "1" }), raw("FEATURE", "History", { code: "1.1" })], {
      keep: ["1", "1.1"],
      reserved: ["1.1"],
    });
    expect(items.map((item) => item.code)).toEqual(["1", "1.1"]);
  });

  it("moves an item with no parent one level up rather than dropping it", () => {
    const items = normalizeIa([raw("FEATURE", "Orphan"), raw("SUB_FEATURE", "Child")]);
    expect(items.map((item) => [item.code, item.level])).toEqual([
      ["1", "MODULE"],
      ["1.1", "FEATURE"],
    ]);
  });

  it("drops items with no name", () => {
    expect(normalizeIa([raw("MODULE", "  ")])).toEqual([]);
  });
});

describe("nextChildCode", () => {
  it("is one past the highest number used under the parent", () => {
    expect(nextChildCode("1", ["1", "1.1", "1.3", "1.3.4", "2.9"])).toBe("1.4");
    expect(nextChildCode(null, ["1", "1.1", "3"])).toBe("4");
    expect(nextChildCode("5", [])).toBe("5.1");
  });
});

describe("diffIa and applyIaDecisions", () => {
  const next = normalizeIa(
    [
      raw("MODULE", "Payments", { code: "1" }),
      raw("FEATURE", "Payment History", { ...byCode(payments, "1.1"), nextScreen: "Payment History (filtered)" }),
      raw("SUB_FEATURE", "Export", byCode(payments, "1.1.1")),
      raw("FEATURE", "Refunds", { code: "1.3" }),
      raw("SUB_FEATURE", "Refund form", { code: "1.3.1" }),
      raw("MODULE", "Login", { code: "2" }),
      raw("FEATURE", "Sign in", byCode(payments, "2.1")),
    ],
    { keep: payments.map((item) => item.code) },
  );

  it("lists what was added, changed and removed", () => {
    const changes = diffIa(payments, next);
    expect(changes.map((change) => [change.code, change.kind, change.fields])).toEqual([
      ["1.1", "CHANGED", ["nextScreen"]],
      ["1.2", "REMOVED", []],
      ["1.3", "ADDED", []],
      ["1.3.1", "ADDED", []],
    ]);
    expect(changes[0]!.before?.nextScreen).toBe("Payment History");
  });

  it("applies everything when nothing is rejected", () => {
    expect(applyIaDecisions(payments, next, [])).toEqual(next);
  });

  it("leaves out a rejected new item with its children, and keeps rejected changes and removals as they were", () => {
    const result = applyIaDecisions(payments, next, ["1.1", "1.2", "1.3"]);
    expect(result.map((item) => item.code)).toEqual(["1", "1.1", "1.1.1", "1.2", "2", "2.1"]);
    expect(byCode(result, "1.1").nextScreen).toBe("Payment History");
    expect(byCode(result, "1.2").name).toBe("Payment Details");
  });

  it("brings back the parent a kept removal needs", () => {
    const withoutLogin = payments.filter((item) => !item.code.startsWith("2"));
    const result = applyIaDecisions(payments, withoutLogin, ["2.1"]);
    expect(result.map((item) => item.code)).toContain("2");
    expect(result.map((item) => item.code)).toContain("2.1");
  });
});

describe("renderIaText", () => {
  const text = renderIaText(payments, { project: "WeBill", version: "1.4" });

  it("is read back by the storyboard as the same items", () => {
    expect(isStoryboardText(text)).toBe(true);
    const items = readIaItems(text);
    expect(items.map((item) => [item.id, item.parentId, item.module])).toEqual([
      ["1.1", "1", "Payments"],
      ["1.1.1", "1.1", "Payments"],
      ["1.2", "1", "Payments"],
      ["2.1", "2", "Login"],
    ]);
    expect(items[0]!.steps).toBe(byCode(payments, "1.1").steps);
  });

  it("draws the screens and the flow between them", () => {
    const board = buildStoryboard(text);
    const names = board.screens.map((screen) => screen.name);
    expect(names).toEqual(expect.arrayContaining(["Home", "Payments", "Payment History", "Payment Details", "Export dialog"]));
    expect(board.unplaced).toEqual([]);
  });
});

describe("iaRequirements", () => {
  it("makes one requirement per item below module level, under its module", () => {
    const requirements = iaRequirements(payments);
    expect(requirements.map((req) => [req.code, req.section])).toEqual([
      ["1.1", "Module 1: Payments"],
      ["1.1.1", "Module 1: Payments"],
      ["1.2", "Module 1: Payments"],
      ["2.1", "Module 2: Login"],
    ]);
    expect(requirements[0]!.acceptanceCriteria).toContain("Tap Apply");
    expect(requirements[0]!.acceptanceCriteria).toContain("Rules and exceptions:\nNo records");
    expect(requirements[0]!.description).toContain("Navigation path: Home > Payments > Payment History");
  });
});

describe("removedIaCodes", () => {
  const removing = (code: string) =>
    payments.map((item) => (item.code === code ? { ...item, changeType: "Removed" } : item));

  it("takes a removed item and everything under it out of the requirements", () => {
    const items = removing("1.1");
    expect([...removedIaCodes(items)]).toEqual(["1.1", "1.1.1"]);
    expect(iaRequirements(items).map((req) => req.code)).toEqual(["1.2", "2.1"]);
  });

  it("treats Cancelled like Removed", () => {
    expect([...removedIaCodes(removing("1.2").map((item) => (item.code === "1.2" ? { ...item, changeType: "Cancelled" } : item)))]).toEqual(["1.2"]);
  });

  it("counts a Change Type set to Removed as a removal, not a change", () => {
    const after = removing("1.2");
    expect(countChanges(diffIa(payments, after), after)).toEqual({ added: 0, changed: 0, removed: 1 });
  });

  it("leaves the other change types alone", () => {
    const items = payments.map((item) => ({ ...item, changeType: "Updated" }));
    expect(removedIaCodes(items).size).toBe(0);
  });
});

describe("spelling out the template's shorthand", () => {
  it("writes the parent's path for Same as parent, and Stays on the screen for Same screen", () => {
    const items = normalizeIa([
      raw("MODULE", "Payments", { code: "1" }),
      raw("FEATURE", "Payment Details", { code: "1.1", navigationPath: "Home > Payments > Payment History > select a payment > Payment Details" }),
      raw("SUB_FEATURE", "Refund", { code: "1.1.1", navigationPath: "Same as parent", nextScreen: "Same screen" }),
      raw("SUB_FEATURE_L2", "Partial refund", { code: "1.1.1.1", navigationPath: "same as parent", nextScreen: "Success toast" }),
    ]);
    const byCode = new Map(items.map((item) => [item.code, item]));
    expect(byCode.get("1.1.1")).toMatchObject({
      navigationPath: "Home > Payments > Payment History > select a payment > Payment Details",
      nextScreen: "Stays on Payment Details",
    });
    expect(byCode.get("1.1.1.1")?.navigationPath).toBe(byCode.get("1.1")?.navigationPath);
  });
});

describe("change types", () => {
  it("reads other spellings as the template's words", () => {
    expect(["removed", "bug fix", "BUGFIX", "Added", "Modified", "Canceled"].map(canonicalChangeType)).toEqual([
      "Removed",
      "Bug Fix",
      "Bug Fix",
      "New",
      "Updated",
      "Cancelled",
    ]);
  });

  it("fills an empty one: New for an item the IA did not have, Updated for a changed one, else as it was", () => {
    const before = payments.map((item) => ({ ...item, changeType: item.code === "1.2" ? "Bug Fix" : "" }));
    const after = [
      ...payments.map((item) => ({
        ...item,
        changeType: "",
        nextScreen: item.code === "1.1" ? "Payment History (filtered)" : item.nextScreen,
      })),
      { ...payments[1]!, code: "1.3", name: "Refunds", changeType: "" },
    ];
    const filled = new Map(fillChangeTypes(after, before).map((item) => [item.code, item.changeType]));
    expect(filled.get("1.1")).toBe("Updated");
    expect(filled.get("1.2")).toBe("Bug Fix");
    expect(filled.get("1.3")).toBe("New");
    expect([...filled.values()].every(Boolean)).toBe(true);
  });
});

describe("iaPath", () => {
  it("joins the names from the module down", () => {
    expect(iaPath(payments, "1.1.1")).toBe("Payments > Payment History > Export");
  });
});

describe("moveIaItem", () => {
  const at = (code: string, name: string): IaItemDto =>
    ({
      code,
      parentCode: code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null,
      level: (["MODULE", "FEATURE", "SUB_FEATURE"] as const)[code.split(".").length - 1]!,
      name,
    }) as IaItemDto;

  it("hands the siblings' Item IDs out again in the new order, children going along", () => {
    const items = [at("1", "A"), at("1.1", "A1"), at("3", "C"), at("3.1", "C1"), at("3.1.1", "C11"), at("4", "D")];
    const { items: moved, renames } = moveIaItem(items, "3", 0);
    expect(moved.map((item) => `${item.code} ${item.name} <${item.parentCode}>`)).toEqual([
      "1 C <null>",
      "1.1 C1 <1>",
      "1.1.1 C11 <1.1>",
      "3 A <null>",
      "3.1 A1 <3>",
      "4 D <null>",
    ]);
    expect([...renames]).toEqual([
      ["3", "1"],
      ["1", "3"],
    ]);
  });

  it("changes nothing when the item stays where it is", () => {
    const items = [at("1", "A"), at("2", "B")];
    expect(moveIaItem(items, "2", 1).renames.size).toBe(0);
    expect(moveIaItem(items, "9", 0).items).toBe(items);
  });
});
