import type { ApiCall } from "@wetestcase/dto";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { writeWorkbook } from "@/utils/xlsx-writer";

import { answer, requestLog, responseLog, uatChecklistSheets, type UatCase, type UatCover } from "./uat-checklist-sheets";

const cover: UatCover = {
  project: "WeBill365",
  client: "MAXIMA Microfinance Plc",
  serviceProvider: "WeBill365",
  environment: "UAT",
  documentNo: "WEBILL365-UAT-20261208",
  version: "1.0",
  issuedAt: new Date(2026, 11, 8),
};

const call: ApiCall = {
  method: "POST",
  url: "https://api.example.test/v2/auth/token",
  status: 200,
  statusText: "OK",
  durationMs: 80,
  startedAt: new Date(2026, 11, 8, 10, 44, 13, 420).toISOString(),
  requestHeaders: { "content-type": "application/json" },
  requestBody: '{"client_id":"abc","client_secret":"s3cret"}',
  responseHeaders: { vary: "Origin" },
  responseType: "application/json",
  responseBody: '{"data":{"access_token":"eyJ.x.y","expires_in":7200},"status":{"code":200,"message":"Success"}}',
};

const base = { description: "", steps: "", expected: "", api: false, abnormal: false };
const cases: UatCase[] = [
  {
    ...base,
    tcId: "Nb-1",
    activity: "Access Token",
    scenario: "Valid credentials",
    api: true,
    ours: { status: "PASSED", actualResult: "long text", executedAt: new Date(2026, 11, 8), tester: "Dara", failure: null, calls: [call] },
  },
  { ...base, tcId: "Ab-1", activity: "Access Token", scenario: "Wrong secret", abnormal: true, api: true },
  { ...base, tcId: "Nb-2", activity: "Web", scenario: "Sign in" },
];

async function book() {
  return XLSX.read(await writeWorkbook(uatChecklistSheets(cover, cases)), { type: "buffer" });
}
const rows = (workbook: XLSX.WorkBook, name: string) =>
  XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name]!, { header: 1, blankrows: true, defval: "" });

describe("the UAT checklist's sheets", () => {
  it("list Normal then Abnormal cases, a group per activity, numbered in that order", async () => {
    const sheet = rows(await book(), "Test Case");
    const firstCells = sheet.map((row) => row[0]).filter((cell) => cell !== "" && cell !== "No");
    expect(firstCells).toEqual([
      "WeBill365 - UAT Test Cases",
      "I. Normal Test Case",
      "Access Token Normal Test Case",
      1,
      "Web Normal Test Case",
      2,
      "II. Abnormal Test Case",
      "Access Token Abnormal Test Case",
      3,
    ]);
    const nb1 = sheet.find((row) => row[1] === "Nb-1")!;
    // An API case's actual result is how it was answered; its calls are evidence.
    expect(nb1.slice(7, 9)).toEqual(['_ HTTP 200, status code 200 "Success".', "Passed"]);
    expect(sheet.find((row) => row[1] === "Ab-1")!.slice(7, 9)).toEqual(["", "Not Run"]);
  });

  it("put the client and provider on the Cover and its sign-off table", async () => {
    const sheet = rows(await book(), "Cover");
    expect(sheet.find((row) => row[1] === "Client")?.[2]).toBe("MAXIMA Microfinance Plc");
    const roles = sheet.find((row) => row[1] === "Role")!.filter(Boolean);
    expect(roles).toEqual([
      "Role",
      "Tested by (MAXIMA Microfinance Plc)",
      "Verified by (MAXIMA Microfinance Plc)",
      "Approved by (MAXIMA Microfinance Plc)",
      "Verified by (WeBill365)",
      "Approved by (WeBill365)",
    ]);
  });

  it("show API cases' requests and responses as evidence, and leave room for the ones not run", async () => {
    const sheet = rows(await book(), "Evidence");
    const ids = sheet.filter((row) => row[1] === "Nb-1" || row[1] === "Ab-1");
    expect(ids.map((row) => row[1])).toEqual(["Nb-1", "Nb-1", "Ab-1", "Ab-1"]);
    const below = (index: number) => sheet[sheet.indexOf(ids[index]!) + 1]![1];
    expect(below(0)).toBe(requestLog(call));
    expect(below(1)).toBe(responseLog(call));
    expect(below(2)).toBe("");
    // Not an API case: no evidence.
    expect(sheet.some((row) => row.includes("Nb-2"))).toBe(false);
  });

  it("have no Evidence sheet without API cases", async () => {
    const sheets = uatChecklistSheets(cover, [cases[2]!]);
    expect(sheets.map((sheet) => sheet.name)).toEqual(["Cover", "Test Case"]);
  });
});

describe("evidence logs", () => {
  it("read as server logs do, with credentials hidden", () => {
    expect(requestLog(call)).toBe(
      [
        "2026-12-08 10:44:13,420",
        "[Request]",
        "[Url] [POST https://api.example.test/v2/auth/token]",
        "[Header] [{content-type=application/json}]",
        '[Body] [{\n  "client_id": "abc",\n  "client_secret": "••••••"\n}]',
      ].join("\n"),
    );
    expect(responseLog(call)).toBe(
      [
        "2026-12-08 10:44:13,500",
        "[Response]",
        "[Url] [POST https://api.example.test/v2/auth/token]",
        "[Header] [{vary=Origin}]",
        '[Body] [{"data":{"access_token":"••••••","expires_in":7200},"status":{"code":200,"message":"Success"}}]',
      ].join("\n"),
    );
    expect(responseLog({ ...call, status: null, statusText: "ECONNREFUSED" })).toContain("No response: ECONNREFUSED");
  });

  it("sum up an answer without a status block, and one with none at all", () => {
    expect(answer({ ...call, status: 400, responseBody: '{"code":"E01","message":"Bad"}' })).toBe('_ HTTP 400, status code E01 "Bad".');
    expect(answer({ ...call, status: 502, responseBody: "<html>" })).toBe("_ HTTP 502.");
  });
});
