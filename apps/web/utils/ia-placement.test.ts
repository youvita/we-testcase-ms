import { describe, expect, it } from "vitest";

import type { IaItemDto } from "@wetestcase/dto";

import { iaFolderNames, iaModuleOrder, iaPlacement, placingCode, splitIaCode } from "./ia-placement";

const item = (
  code: string,
  level: IaItemDto["level"],
  name: string,
): IaItemDto =>
  ({
    code,
    parentCode: code.includes(".")
      ? code.slice(0, code.lastIndexOf("."))
      : null,
    level,
    name,
  }) as IaItemDto;

const items = [
  item("1", "MODULE", "Login 2FA (OTP)"),
  item("1.1", "FEATURE", "Common OTP rules"),
  item("1.1.2", "SUB_FEATURE", "OTP expiry"),
  item("1.1.2.1", "SUB_FEATURE_L2", "Expiry message"),
  item("2", "MODULE", "Settings"),
];

describe("iaPlacement", () => {
  it("puts a case in its IA module's folder, its feature's module and its sub-feature's sub-module", () => {
    const folder = "Login 2FA (OTP)";
    expect(iaPlacement(items, "1.1")).toEqual({ folder, module: "1.1 Common OTP rules", subModule: null });
    expect(iaPlacement(items, "1.1.2")).toEqual({ folder, module: "1.1 Common OTP rules", subModule: "1.1.2 OTP expiry" });
    expect(iaPlacement(items, "1.1.2.1")).toEqual({
      folder,
      module: "1.1 Common OTP rules",
      subModule: "1.1.2 OTP expiry",
    });
  });

  it("places a module's own case by its name, and nothing for an unknown code", () => {
    expect(iaPlacement(items, "2")).toEqual({ folder: "Settings", module: "Settings", subModule: null });
    expect(iaPlacement(items, "9.9")).toBeNull();
  });
});

describe("iaFolderNames", () => {
  it("lists the IA modules that hold cases, in IA order", () => {
    expect(iaFolderNames([item("10", "MODULE", "Later"), ...items])).toEqual(["Login 2FA (OTP)", "Settings", "Later"]);
  });
});

describe("iaModuleOrder", () => {
  it("lists the folders in IA order", () => {
    expect(iaModuleOrder([...items, item("1.10", "FEATURE", "Later"), item("1.2", "FEATURE", "Next")])).toEqual([
      "Login 2FA (OTP)",
      "1.1 Common OTP rules",
      "1.2 Next",
      "1.10 Later",
      "Settings",
    ]);
  });
});

describe("placingCode", () => {
  it("prefers the code the TC ID was made from, else the first in IA order", () => {
    expect(placingCode("TC-1.1.2-03", ["1.1.3", "1.1.2"])).toBe("1.1.2");
    expect(placingCode("TC-LOGIN-01", ["1.10", "1.9"])).toBe("1.9");
    expect(placingCode(null, [])).toBeUndefined();
  });
});

describe("splitIaCode", () => {
  it("splits a name Organize by IA wrote into its code and name", () => {
    expect(splitIaCode("6.1 2FA / OTP Settings")).toEqual({ code: "6.1", label: "2FA / OTP Settings" });
    expect(splitIaCode("1.1.2 OTP expiry")).toEqual({ code: "1.1.2", label: "OTP expiry" });
    expect(splitIaCode("Payments")).toEqual({ code: null, label: "Payments" });
    expect(splitIaCode("2FA settings")).toEqual({ code: null, label: "2FA settings" });
  });
});
