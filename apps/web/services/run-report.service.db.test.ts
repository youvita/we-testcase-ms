import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, resetDatabase } from "@/test/db";

import { buildRunSignOffReport } from "./run-report.service";

beforeEach(resetDatabase);

function sheet(buffer: Buffer, name: string) {
  const book = XLSX.read(buffer);
  const found = book.Sheets[name];
  return found ? XLSX.utils.sheet_to_json<(string | number)[]>(found, { header: 1, defval: "" }) : null;
}

/** The value beside a label in the Cover's document information. */
const coverValue = (buffer: Buffer, label: string) => sheet(buffer, "Cover")!.find((row) => row[1] === label)?.[2];

/** Each case row of the Test Case sheet: [TC ID, Actual Result, Status]. */
const caseRows = (buffer: Buffer) =>
  sheet(buffer, "Test Case")!
    .filter((row) => typeof row[0] === "number")
    .map((row) => [row[1], row[7], row[8]]);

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
    // Laid out as the UAT checklist; no API cases, so no Evidence sheet.
    expect(XLSX.read(buffer).SheetNames).toEqual(["Cover", "Test Case"]);
    const value = (label: string) => coverValue(buffer, label);
    expect(value("Run")).toBe("Run #NZY7S");
    expect(value("Type")).toBe("Smoke test");
    expect(value("Environment")).toBe("SIT");
    expect(value("Results")).toMatch(/^2 test cases: 2 passed, 0 failed, 0 script error, 0 not run · pass rate 100%/);
    expect(value("Conclusion")).toBe("Ready for sign-off");
    expect(String(value("Document No."))).toMatch(/^WEBILL365-BA-TSR-\d{8}-NZY7S$/);
    expect(caseRows(buffer)).toEqual([
      ["TC-1", "", "Passed"],
      ["TC-2", "", "Passed"],
    ]);
  });

  it("is not ready for sign-off when a case failed or did not run", async () => {
    const { run } = await setUp(["PASSED", "FAILED", "SKIPPED"], "FAILED");

    const { buffer } = await buildRunSignOffReport(run.id);

    const value = (label: string) => coverValue(buffer, label);
    expect(value("Conclusion")).toBe("Not ready for sign-off: exit criteria not met");
    expect(value("All test cases executed")).toMatch(/^Not met/);
    expect(value("All test cases passed")).toMatch(/^Not met/);
    expect(value("Results")).toContain("pass rate 50%");

    const [, failed, skipped] = caseRows(buffer);
    expect(failed![0]).toBe("TC-2");
    expect(failed![2]).toBe("Failed");
    expect(String(failed![1])).not.toBe("");
    expect(skipped).toEqual(["TC-3", "", "Not Run"]);
  });

  it("refuses a run that has not finished", async () => {
    const { run } = await setUp(["PASSED"], "RUNNING");
    await expect(buildRunSignOffReport(run.id)).rejects.toThrow("not finished");
  });
});
