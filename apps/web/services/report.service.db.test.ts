import JSZip from "jszip";
import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { createProject, createTestCase, createUser, resetDatabase } from "@/test/db";

import { recordExecution } from "./execution.service";
import { importTestCases } from "./import.service";
import {
  buildClientAcceptancePdf,
  buildClientPackage,
  buildExcelReport,
  buildUatChecklist,
  listFilterFromQuery,
} from "./report.service";
import { listTestCases } from "./test-case.service";
import { testCaseQuerySchema } from "@/lib/validations";

beforeEach(resetDatabase);

function sheet(buffer: Buffer, name: string) {
  const book = XLSX.read(buffer);
  return XLSX.utils.sheet_to_json<(string | number)[]>(book.Sheets[name]!, { header: 1 });
}

describe("exporting the filtered test case list", () => {
  it("exports exactly the cases the list shows, and says how it was filtered", async () => {
    const { project, module } = await createProject();
    const checkout = await prisma.module.create({ data: { projectId: project.id, name: "Checkout" } });
    const a = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const b = await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await createTestCase(project.id, checkout.id, "TC-3", "Pay");
    await prisma.testCase.update({ where: { id: a.id }, data: { status: "FAILED", priority: "HIGH" } });
    await prisma.testCase.update({ where: { id: b.id }, data: { status: "PASSED", priority: "HIGH" } });

    const params = new URLSearchParams({ moduleId: module.id, priority: "HIGH", search: "sign", page: "2" });
    // The export ignores paging: every matching case, not just the page on screen.
    const listed = await listTestCases(
      project.id,
      testCaseQuerySchema.parse({ ...Object.fromEntries(params), page: "1" }),
    );
    const list = await listFilterFromQuery(project.id, params);
    const buffer = await buildExcelReport(project.id, "cases", { filter: list!.filter, filterLabels: list!.labels });

    const summary = sheet(buffer, "Summary");
    const value = (label: string) => summary.find((row) => row[0] === label)?.[1];
    expect(value("Scope")).toBe('Search "sign", Module: Login, Priority: High');
    expect([value("Total Test Cases"), value("Passed"), value("Failed")]).toEqual([2, 1, 1]);
    // Module progress lists only the modules exported.
    expect(summary.some((row) => row[0] === "Checkout")).toBe(false);

    const rows = sheet(buffer, "Test Cases").slice(1).map((row) => row[0]);
    expect(rows).toEqual(listed.items.map((tc) => tc.tcId).sort());
    expect(rows).toEqual(["TC-1", "TC-2"]);
  });

  it("exports only the signed-off cases not run yet when the Ready to test toggle is on", async () => {
    const { project, module } = await createProject();
    await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const run = await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await prisma.testCase.update({ where: { id: run.id }, data: { status: "PASSED" } });

    const list = await listFilterFromQuery(project.id, new URLSearchParams({ readyToTest: "yes" }));
    const buffer = await buildExcelReport(project.id, "cases", { filter: list!.filter, filterLabels: list!.labels });

    const summary = sheet(buffer, "Summary");
    expect(summary.find((row) => row[0] === "Scope")?.[1]).toBe("Ready to test (not run yet)");
    expect(sheet(buffer, "Test Cases").slice(1).map((row) => row[0])).toEqual(["TC-1"]);
  });

  it("is a sign-off report: who prepared it, the exit criteria, the conclusion and room to sign", async () => {
    const { project, module } = await createProject();
    const high = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    const low = await createTestCase(project.id, module.id, "TC-2", "Sign out");
    const accepted = await createTestCase(project.id, module.id, "TC-3", "Remember me");
    await prisma.testCase.update({ where: { id: high.id }, data: { status: "PASSED", priority: "HIGH" } });
    await prisma.testCase.update({ where: { id: low.id }, data: { status: "FAILED", priority: "LOW" } });
    await prisma.testCase.update({
      where: { id: accepted.id },
      data: { status: "FAILED", priority: "HIGH", fixStatus: "WONT_FIX" },
    });

    const summary = sheet(await buildExcelReport(project.id, "summary", { preparedBy: "Quinn QA" }), "Summary");
    const row = (label: string) => summary.find((cells) => cells[0] === label);

    expect(summary[0]?.[0]).toBe("Test Sign-off Report");
    expect(row("Prepared By")?.[1]).toBe("Quinn QA");
    expect(row("Scope")?.[1]).toBe("All test cases");
    expect(row("All test cases executed")?.[1]).toBe("Met");
    // Won't fix is accepted, not open.
    expect(row("No open Critical or High priority defects")?.[1]).toBe("Met");
    expect(row("No other open defects")?.slice(1)).toEqual(["Not met", "1 open (Medium / Low)"]);
    expect(row("Conclusion")?.[1]).toMatch(/^Ready for sign-off with conditions/);
    expect(row("High")?.slice(1)).toEqual([2, 1, 1, 0, 0, "50%"]);
    expect(row("Role")).toEqual(["Role", "Name", "Signature", "Date"]);
    // QA Lead and PO sign testing off; the client's acceptance is its own step.
    expect(summary.slice(-2).map((cells) => cells[0])).toEqual(["QA Lead", "Product Owner"]);
  });

  it("makes a client acceptance PDF, even with text the PDF font cannot draw", async () => {
    const { project, module } = await createProject();
    const khmer = await createTestCase(project.id, module.id, "TC-1", "ឈ្មោះអតិថិជន Customer name");
    await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await prisma.testCase.update({ where: { id: khmer.id }, data: { status: "FAILED", priority: "LOW" } });

    const pdf = await buildClientAcceptancePdf(project.id);

    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("makes a UAT checklist of the listed cases in the client's layout, with our results and the Verifier left empty", async () => {
    const { project, module } = await createProject();
    const qa = await createUser("QA");
    const high = await createTestCase(project.id, module.id, "TC-1", "Sign in");
    await createTestCase(project.id, module.id, "TC-2", "Sign out");
    await prisma.testCase.update({
      where: { id: high.id },
      data: { priority: "HIGH", steps: "1. Open the app", expectedResult: "The home page shows" },
    });

    await recordExecution(high.id, qa.id, { status: "FAILED", actualResult: "Nothing happens" });

    const list = await listFilterFromQuery(project.id, new URLSearchParams({ priority: "HIGH" }));
    const buffer = await buildUatChecklist(project.id, { filter: list!.filter, filterLabels: list!.labels });

    // No API cases: no Evidence sheet.
    expect(XLSX.read(buffer).SheetNames).toEqual(["Cover", "Test Case"]);
    const cover = sheet(buffer, "Cover");
    expect(cover.find((row) => row[1] === "Scope")?.[2]).toBe("Priority: High");
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(XLSX.read(buffer).Sheets["Test Case"]!, { header: 1, defval: "" });
    const header = rows.find((row) => row[1] === "Test Case ID")!;
    expect(header.slice(0, 12)).toEqual([
      "No", "Test Case ID", "Test Activity", "Test Scenario", "Test Case Description", "Test Step Description",
      "Expected Result", "Actual Result", "Status", "Comment", "Test Date", "Sign Off",
    ]);
    expect(rows[rows.indexOf(header) + 1]!.slice(11)).toEqual(["Tester", "Verifier"]);
    const cases = rows.filter((row) => typeof row[0] === "number");
    expect(cases).toHaveLength(1);
    expect(cases[0]!.slice(0, 7)).toEqual([1, "TC-1", "Login", "Sign in", "", "1. Open the app", "The home page shows"]);
    // Our latest result.
    expect(cases[0]!.slice(7, 10)).toEqual(["Nothing happens", "Failed", ""]);
    // Test Date, Tester and Verifier are left for people to fill in.
    expect(cases[0]!.slice(10)).toEqual(["", "", ""]);
    expect(rows.some((row) => row[0] === "Login Normal Test Case")).toBe(true);
  });

  it("packs the completed UAT checklist and the client acceptance into one zip", async () => {
    const { project, module } = await createProject();
    await createTestCase(project.id, module.id, "TC-1", "Sign in");

    const { zip, stem } = await buildClientPackage(project.id);

    const files = (await JSZip.loadAsync(zip)).files;
    expect(Object.keys(files).sort()).toEqual([
      `${stem}-client-acceptance.pdf`,
      `${stem}-uat-checklist-completed.xlsx`,
    ]);
    const checklist = Buffer.from(await files[`${stem}-uat-checklist-completed.xlsx`]!.async("uint8array"));
    expect(sheet(checklist, "Cover").find((row) => row[1] === "Document No.")?.[2]).toMatch(/-UAT-\d{8}$/);
    const pdf = Buffer.from(await files[`${stem}-client-acceptance.pdf`]!.async("uint8array"));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("is no filter at all when the list is unfiltered", async () => {
    const { project } = await createProject();
    expect(await listFilterFromQuery(project.id, new URLSearchParams({ page: "3", sort: "priority" }))).toBeNull();
  });
});

describe("the results report's case sheets", () => {
  it("leave out Sub-module and Platform, and import back without changing either", async () => {
    const { project, module, owner } = await createProject();
    await prisma.project.update({ where: { id: project.id }, data: { platforms: ["WEB", "API"] } });
    const api = await createTestCase(project.id, module.id, "TC-API-1", "Token is issued");
    await prisma.testCase.update({
      where: { id: api.id },
      data: { platform: "API", subModule: "Token", status: "FAILED" },
    });

    await prisma.testExecution.create({
      data: {
        testCaseId: api.id,
        testerId: owner.id,
        status: "FAILED",
        actualResult: 'POST /oauth2/token → 401 Unauthorized\nRequest:\ngrant_type=client_credentials\nResponse:\n{"code":"900902"}',
      },
    });

    await prisma.testCase.update({ where: { id: api.id }, data: { polarity: "NEGATIVE" } });
    const cases = await buildExcelReport(project.id, "cases");
    expect(sheet(cases, "Test Cases")[0]).toEqual([
      "TC ID",
      "Module",
      "Test Case",
      "Preconditions",
      "Steps",
      "Expected Result",
      "Test Type",
      "Pos / Neg",
      "Priority",
      "Status",
      "Remarks",
    ]);
    // The latest result's actual result, e.g. an API case's request and response.
    const apiRow = sheet(cases, "Test Cases").find((row) => row[0] === "TC-API-1")!;
    expect(apiRow.at(-1)).toContain("POST /oauth2/token → 401 Unauthorized\nRequest:");
    const failed = sheet(await buildExcelReport(project.id, "failed"), "Failed & Blocked")[0];
    expect(failed).not.toContain("Sub-module");
    expect(failed).not.toContain("Platform");

    // Edited and sent back: the title changes, the platform and sub-module stay.
    const book = XLSX.read(cases);
    const casesSheet = book.Sheets["Test Cases"]!;
    casesSheet["C2"] = { t: "s", v: "Token is issued for valid credentials" };
    const edited = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const summary = await importTestCases(project.id, { buffer: edited, fileName: "report.xlsx" }, "update");
    // The Test Cases sheet, not the Summary in front of it.
    expect(summary).toMatchObject({ sheetName: "Test Cases", created: 0, updated: 1 });

    const after = await prisma.testCase.findUniqueOrThrow({ where: { id: api.id } });
    expect(after).toMatchObject({
      title: "Token is issued for valid credentials",
      platform: "API",
      subModule: "Token",
      polarity: "NEGATIVE",
    });
  });
});
