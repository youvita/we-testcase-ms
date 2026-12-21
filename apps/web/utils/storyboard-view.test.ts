import { describe, expect, it } from "vitest";
import type { StoryboardItemDto } from "@wetestcase/dto";

import { arrowRoute, boundsOf, isFiltering, itemMatches, itemState, NO_FILTER, screenMatches } from "./storyboard-view";

const item = (over: Partial<StoryboardItemDto>): StoryboardItemDto => ({
  id: "1.1",
  parentId: "1",
  level: "Feature",
  name: "Export payments",
  change: "New",
  module: "Payments",
  navigationPath: "",
  nextScreen: "",
  steps: "",
  rules: "",
  role: "",
  priority: "",
  questions: "",
  requirementId: null,
  testCases: [],
  ...over,
});

const tc = (status: StoryboardItemDto["testCases"][number]["status"]) => ({ id: status, tcId: "TC-1", title: "", status });

describe("storyboard view", () => {
  it("rates a feature by its worst test case", () => {
    expect(itemState(item({}))).toBe("NONE");
    expect(itemState(item({ testCases: [tc("PASSED"), tc("NOT_RUN")] }))).toBe("NOT_RUN");
    expect(itemState(item({ testCases: [tc("PASSED"), tc("BLOCKED"), tc("FAILED")] }))).toBe("FAILED");
    expect(itemState(item({ testCases: [tc("PASSED")] }))).toBe("PASSED");
  });

  it("finds features by name, Item ID, status and module", () => {
    const failed = item({ testCases: [tc("FAILED")] });
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(itemMatches(failed, { ...NO_FILTER, query: "  export  PAY" })).toBe(true);
    expect(itemMatches(failed, { ...NO_FILTER, query: "1.1" })).toBe(true);
    expect(itemMatches(failed, { ...NO_FILTER, query: "login" })).toBe(false);
    expect(itemMatches(failed, { ...NO_FILTER, states: ["FAILED", "BLOCKED"] })).toBe(true);
    expect(itemMatches(failed, { ...NO_FILTER, states: ["PASSED"] })).toBe(false);
    expect(itemMatches(failed, { ...NO_FILTER, module: "Auth" })).toBe(false);
  });

  it("finds a screen by its name only when searching alone", () => {
    const screen = { name: "Payment History" };
    expect(screenMatches(screen, [], { ...NO_FILTER, query: "history" })).toBe(true);
    expect(screenMatches(screen, [], { ...NO_FILTER, query: "history", states: ["FAILED"] })).toBe(false);
    expect(screenMatches(screen, [item({ testCases: [tc("FAILED")] })], { ...NO_FILTER, states: ["FAILED"] })).toBe(true);
    expect(screenMatches(screen, [], NO_FILTER)).toBe(true);
  });

  it("routes an arrow by where the cards stand", () => {
    const a = { x: 0, y: 0, width: 100, height: 80 };
    expect(arrowRoute(a, { x: 200, y: 300, width: 100, height: 80 })).toBe("forward");
    expect(arrowRoute(a, { x: 20, y: 200, width: 100, height: 80 })).toBe("down");
    expect(arrowRoute({ ...a, y: 300 }, { x: 20, y: 0, width: 100, height: 80 })).toBe("up");
    expect(arrowRoute({ ...a, x: 400 }, a)).toBe("back");
    // Side by side but too close for a curve: around the cards.
    expect(arrowRoute(a, { x: 110, y: 0, width: 100, height: 80 })).toBe("back");
  });

  it("measures the board", () => {
    expect(boundsOf([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(
      boundsOf([
        { x: -40, y: 10, width: 100, height: 50 },
        { x: 200, y: -20, width: 100, height: 50 },
      ]),
    ).toEqual({ x: -40, y: -20, width: 340, height: 80 });
  });
});
