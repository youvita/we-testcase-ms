import { describe, expect, it } from "vitest";
import type { AiJobDto } from "@wetestcase/dto";

import { isFixed, isSuperseded, outcomeOf } from "./ai-job";

const job = (over: Partial<AiJobDto>) =>
  ({
    kind: "GENERATE_TEST_CASES",
    status: "SUCCEEDED",
    error: null,
    docId: null,
    targets: ["r1"],
    createdAt: "2026-12-01T09:00:00.000Z",
    ...over,
  }) as AiJobDto;

describe("AI job facts", () => {
  it("tells a cancelled job from a failed one", () => {
    expect(outcomeOf(job({ status: "RUNNING" }))).toBe("ACTIVE");
    expect(outcomeOf(job({ status: "QUEUED" }))).toBe("ACTIVE");
    expect(outcomeOf(job({ status: "FAILED", error: "Cancelled by Alice." }))).toBe("CANCELLED");
    expect(outcomeOf(job({ status: "FAILED", error: "Stopped before it started: the server restarted." }))).toBe(
      "CANCELLED",
    );
    expect(outcomeOf(job({ status: "FAILED", error: "The bridge timed out" }))).toBe("FAILED");
    expect(outcomeOf(job({}))).toBe("SUCCEEDED");
  });

  it("knows a failure that a later run redid", () => {
    const failed = job({ status: "FAILED", error: "x" });
    const later = (over: Partial<AiJobDto>) => job({ createdAt: "2026-12-01T10:00:00.000Z", ...over });
    expect(isFixed(failed, [later({ targets: ["r1", "r2"] })])).toBe(true);
    expect(isFixed(failed, [later({ status: "FAILED" })])).toBe(false);
    expect(isSuperseded(failed, [later({ status: "FAILED" })])).toBe(true);
    expect(isSuperseded(failed, [later({ targets: ["r2"] })])).toBe(false);
    expect(isSuperseded(failed, [job({ createdAt: "2026-12-01T08:00:00.000Z" })])).toBe(false);
  });
});
