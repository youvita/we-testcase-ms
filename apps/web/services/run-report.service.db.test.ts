import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { buildRunSignOffReport } from "./run-report.service";

beforeEach(resetDatabase);

function sheet(buffer: Buffer, name: string) {
  const book = XLSX.read(buffer);
  const found = book.Sheets[name];
  return found ? XLSX.utils.sheet_to_json<(string | number)[]>(found, { header: 1 }) : null;
}

async function setUp(statuses: ("PASSED" | "FAILED" | "SKIPPED")[], runStatus: "PASSED" | "FAILED" | "RUNNING") {
  const { project, module, owner } = await createProject("WeBill365 BA");
  const cases = await Promise.all(
    statuses.map((_, i) => createTestCase(project.id, module.id, `TC-${i + 1}`, `Case ${i + 1}`)),
  );
  const run = await prisma.testRun.create({
    data: {
      projectId: project.id,
      environmentName: "SIT",
      createdById: owner.id,
      status: runStatus,
      recordResults: false,
      smoke: true,
      inOrder: true,
      code: "NZY7S",
      total: statuses.length,
      items: {
        create: statuses.map((status, i) => ({
          position: i,
          code: `await page.goto("/");`,
          status,
          durationMs: 450,
          error: status === "FAILED" ? "Error: expect(received).toBe(expected)\nExpected: 200\nReceived: 500" : null,
          testCaseId: cases[i]!.id,
        })),
      },
    },
  });
  return { run };
}

describe("a run's sign-off report", () => {
  it("signs off a run where every case passed, from the run alone", async () => {
    const { run } = await setUp(["PASSED", "PASSED"], "PASSED");

    const { buffer, filename } = await buildRunSignOffReport(run.id, { preparedBy: "Admin" });

    expect(filename).toMatch(/^WEBILL365-BA-Report-\d{8}\.xlsx$/);
    const summary = sheet(buffer, "Summary")!;
    const value = (label: string) => summary.find((row) => row[0] === label)?.[1];
    expect(value("Run")).toBe("Run #NZY7S");
    expect(value("Type")).toBe("Smoke test");
    expect(value("Test Environment")).toBe("SIT");
    expect([value("Total Test Cases"), value("Passed"), value("Failed")]).toEqual([2, 2, 0]);
    expect(value("Pass Rate %")).toBe("100%");
    expect(value("Conclusion")).toBe("Ready for sign-off");
    expect(String(value("Document No."))).toMatch(/^WEBILL365-BA-TSR-\d{8}-NZY7S$/);

    const results = sheet(buffer, "Results")!;
    expect(results.slice(1).map((row) => [row[1], row[6]])).toEqual([
      ["TC-1", "Passed"],
      ["TC-2", "Passed"],
    ]);
    // Nothing to show: no failures, no API calls, no evidence files.
    expect(sheet(buffer, "Evidence")).toBeNull();
  });

  it("is not ready for sign-off when a case failed or did not run", async () => {
    const { run } = await setUp(["PASSED", "FAILED", "SKIPPED"], "FAILED");

    const { buffer } = await buildRunSignOffReport(run.id);

    const summary = sheet(buffer, "Summary")!;
    const row = (label: string) => summary.find((r) => r[0] === label);
    expect(row("Conclusion")?.[1]).toBe("Not ready for sign-off: exit criteria not met");
    expect(row("All test cases executed")?.[1]).toBe("Not met");
    expect(row("All test cases passed")?.[1]).toBe("Not met");
    expect(row("Pass Rate %")?.[1]).toBe("50%");

    const failed = sheet(buffer, "Results")!.find((r) => r[1] === "TC-2")!;
    expect(failed[6]).toBe("Failed");
    expect(String(failed[9])).not.toBe("");
    expect(sheet(buffer, "Evidence")!.slice(1).map((r) => r[0])).toEqual(["TC-2"]);
  });

  it("refuses a run that has not finished", async () => {
    const { run } = await setUp(["PASSED"], "RUNNING");
    await expect(buildRunSignOffReport(run.id)).rejects.toThrow("not finished");
  });
});
