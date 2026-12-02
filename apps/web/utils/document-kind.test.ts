import { describe, expect, it } from "vitest";

import { detectDocKind, kindNamedIn } from "./document-kind";

const prose = "Some text about the feature that is long enough to be a paragraph of a document.";

describe("detectDocKind", () => {
  it("reads the kind from the file name", () => {
    expect(detectDocKind({ fileName: "WeBill365 2FA — FRD.md", content: prose })).toBe("FRD");
    expect(detectDocKind({ fileName: "Payments_PRD_v2.docx", content: prose })).toBe("PRD");
    expect(detectDocKind({ fileName: "Functional-Specification.pdf", content: prose })).toBe("FRD");
  });

  it("prefers the title and file name over the text", () => {
    expect(
      detectDocKind({ title: "Checkout PRD", content: "# Functional requirements\n" + prose }),
    ).toBe("PRD");
  });

  it("reads the opening when the name says nothing", () => {
    expect(detectDocKind({ fileName: "2fa.md", content: "# Product Requirements Document\n" + prose })).toBe("PRD");
    expect(
      detectDocKind({ fileName: "2fa.md", content: "# Functional Requirements Document\n\n## Functional requirements\n" + prose }),
    ).toBe("FRD");
  });

  it("takes whichever the opening names first", () => {
    expect(
      detectDocKind({ content: "# Product requirements: 2FA\n\n## Functional requirements\n" + prose }),
    ).toBe("PRD");
  });

  it("does not take non-functional requirements for an FRD", () => {
    expect(detectDocKind({ content: "## Non-functional requirements\n" + prose })).toBe("OTHER");
    expect(detectDocKind({ content: "## Nonfunctional requirements\n" + prose })).toBe("OTHER");
  });

  it("does not match words that only contain the letters", () => {
    expect(detectDocKind({ title: "PRDX import", content: prose })).toBe("OTHER");
  });

  it("calls API specs Other", () => {
    expect(detectDocKind({ fileName: "openapi.yaml", content: "# Billing API — API reference\n" })).toBe("OTHER");
    expect(detectDocKind({ fileName: "collection.json", content: prose })).toBe("OTHER");
    expect(detectDocKind({ title: "Billing FRD", content: "# Billing — API reference\n" + prose })).toBe("OTHER");
  });

  it("calls anything else Other", () => {
    expect(detectDocKind({ title: "Release notes", fileName: "notes.txt", content: prose })).toBe("OTHER");
  });
});

describe("the IA template", () => {
  // As the upload reads a filled-in sheet: its title, its instructions (which
  // name a PRD before an FRD), then one block per row.
  const sheet = [
    "## IA",
    "",
    "REQUIREMENTS SHEET",
    "Fill in this sheet instead of writing a PRD and an FRD. The PM / Product Owner fills it in and approves it.",
    "",
    "### 1 Payments",
    "- Level: Module",
    "- Navigation Path: Home > Payments",
    "- Next Screen / Page / Dialog: Payment History",
  ].join("\n");

  it("is an FRD by its columns, whatever its title and name say", () => {
    expect(detectDocKind({ fileName: "Weloan365_Mobile_Banking_IA_Template.xlsx", content: sheet })).toBe("FRD");
    expect(detectDocKind({ fileName: "Loan PRD_IA_Template.xlsx", content: sheet })).toBe("FRD");
  });

  it("is an FRD by its header too, before any row is filled in", () => {
    const empty = "## IA\n\nREQUIREMENTS SHEET\nFill in this sheet instead of writing a PRD and an FRD.\nProduct / Project Target Version\n";
    expect(detectDocKind({ fileName: "Loan PRD_IA_Template.xlsx", content: empty })).toBe("FRD");
    // Another sheet that happens to be called IA is not taken for it.
    expect(detectDocKind({ fileName: "notes.xlsx", content: "## IA\n\nProduct requirements for the IA rework" })).toBe("PRD");
  });
});

describe("kindNamedIn", () => {
  it("tells the kind from the name alone, or nothing", () => {
    expect(kindNamedIn({ fileName: "IA_Template_FRD.xlsx" })).toBe("FRD");
    expect(kindNamedIn({ title: "Billing PRD v2" })).toBe("PRD");
    expect(kindNamedIn({ fileName: "WeBill365 2FA Login.xlsx" })).toBeNull();
  });
});
