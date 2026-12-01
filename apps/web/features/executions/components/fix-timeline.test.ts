import { describe, expect, it } from "vitest";

import type { ExecutionWithDetails } from "@/types";

import { earlierMilestones, resolveAttribution, visibleStages } from "./fix-timeline";

const someone = { by: "Alice Admin", at: new Date("2026-10-23T07:57:00Z") };
const none = { failed: someone, investigating: null, fixed: null, retesting: null, passed: null, client: null };

const labels = (stages: { label: string }[]) => stages.map((stage) => stage.label);

describe("visibleStages", () => {
  it("shows only Failed → Passed when the retest passed with no steps between", () => {
    expect(labels(visibleStages("PASSED", { ...none, passed: someone }))).toEqual([
      "Failed",
      "Passed",
    ]);
  });

  it("shows just Passed when the case passed on its first run", () => {
    expect(labels(visibleStages("PASSED", { ...none, failed: null, passed: someone }))).toEqual([
      "Passed",
    ]);
  });

  it("keeps the steps someone actually took before it passed", () => {
    const stages = visibleStages("PASSED", {
      ...none,
      investigating: someone,
      fixed: someone,
      passed: someone,
    });
    expect(labels(stages)).toEqual(["Failed", "Investigating", "Fix ready", "Passed"]);
  });

  it("shows the whole road while the case is still open", () => {
    expect(visibleStages("FAILED", none)).toHaveLength(5);
  });
});

/** A result as the history lists it; newest first in the arrays below. */
function result(
  status: ExecutionWithDetails["status"],
  at: string,
  client?: { name: string; testedOn: string },
): ExecutionWithDetails {
  return {
    status,
    executedAt: new Date(at),
    tester: { id: "alice", name: "Alice Admin", email: "", image: null },
    clientTester: client?.name ?? null,
    comment: client ? `Client UAT · tested ${client.testedOn} · checklist X-UAT-20261201` : null,
  } as ExecutionWithDetails;
}

describe("a client's result in the progress", () => {
  const dara = { name: "Sok Dara", testedOn: "2026-11-30" };

  it("keeps the retest that resolved it as Passed, and adds the client's check after", () => {
    const history = [
      result("PASSED", "2026-12-01T04:08:00Z", dara),
      result("PASSED", "2026-10-23T07:05:00Z"),
      result("FAILED", "2026-10-23T07:01:00Z"),
    ];
    const attribution = resolveAttribution("PASSED", "NONE", history, [], { by: null, at: null });

    expect(attribution.passed).toEqual({ by: "Alice Admin", at: new Date("2026-10-23T07:05:00Z") });
    expect(attribution.client).toEqual({
      by: "Sok Dara (client)",
      at: new Date("2026-12-01T04:08:00Z"),
      detail: "Tested 2026-11-30 · imported by Alice Admin",
    });
    expect(labels(visibleStages("PASSED", attribution))).toEqual(["Failed", "Passed", "Verified"]);
  });

  it("names the client under Failed when they failed it", () => {
    const history = [result("FAILED", "2026-12-01T04:08:00Z", dara), result("PASSED", "2026-10-23T07:05:00Z")];
    const attribution = resolveAttribution("FAILED", "NONE", history, [], { by: null, at: null });

    expect(attribution.failed?.by).toBe("Sok Dara (client)");
  });

  it("credits the client with Passed when nobody else passed it after their failure", () => {
    const history = [result("PASSED", "2026-12-03T04:00:00Z", dara), result("FAILED", "2026-12-01T04:08:00Z", dara)];
    const attribution = resolveAttribution("PASSED", "NONE", history, [], { by: null, at: null });

    expect(attribution.passed?.by).toBe("Sok Dara (client)");
    expect(attribution.client).toBeNull();
  });
});

describe("earlier results above the current round", () => {
  const dara = { name: "Sok Dara", testedOn: "2026-11-30" };

  it("keeps the pass before a client's failure", () => {
    const history = [result("FAILED", "2026-12-01T04:08:00Z", dara), result("PASSED", "2026-10-30T07:50:00Z")];
    expect(earlierMilestones(history)).toEqual([
      { label: "Passed", attribution: { by: "Alice Admin", at: new Date("2026-10-30T07:50:00Z") } },
    ]);
  });

  it("shows each change of result once, oldest first, the last three", () => {
    const history = [
      result("FAILED", "2026-12-05T00:00:00Z", dara),
      result("PASSED", "2026-12-04T00:00:00Z", dara),
      result("PASSED", "2026-12-03T00:00:00Z"),
      result("PASSED", "2026-12-02T00:00:00Z"),
      result("FAILED", "2026-12-01T00:00:00Z"),
      result("PASSED", "2026-11-30T00:00:00Z"),
    ];
    expect(earlierMilestones(history).map((milestone) => milestone.label)).toEqual([
      "Failed",
      "Passed",
      "Verified",
    ]);
  });

  it("is nothing when the case never failed", () => {
    expect(earlierMilestones([result("PASSED", "2026-10-30T07:50:00Z")])).toEqual([]);
  });
});
