import { describe, expect, it } from "vitest";

import { detectDocKind } from "./document-kind";
import { devRequestTitle, isDevRequestName, readDevRequest } from "./dev-request";

const FRONT = `---
id: DR-261222-001
title: Annuity collection fee makes the monthly Total uneven (Loan Detail → Loan Suggestion)
category: weloan365
---

## 배경 및 목적
The PRD says…`;

describe("development requests from WE-ADP Builder", () => {
  it("reads the number and title from the front matter", () => {
    const request = readDevRequest(FRONT);
    expect(request?.id).toBe("DR-261222-001");
    expect(devRequestTitle(request!)).toBe(
      "DR-261222-001 Annuity collection fee makes the monthly Total uneven (Loan Detail → Loan Suggestion)",
    );
    expect(readDevRequest(FRONT.replace(/\n/g, "\r\n"))?.id).toBe("DR-261222-001");
  });

  it("reads them from the bundle's dev-request.md heading", () => {
    expect(readDevRequest("# DR-261217-012 CBC Score card\n\n| | |")).toEqual({
      id: "DR-261217-012",
      title: "CBC Score card",
    });
  });

  it("is not fooled by a document that only mentions one", () => {
    expect(readDevRequest("# Loan FRD\n\nFrom DR-261222-001.")).toBeNull();
    expect(readDevRequest("---\ntitle: FRD\n---\n# DR-261222-001")).toBeNull();
    expect(readDevRequest("")).toBeNull();
  });

  it("goes up as an FRD, whatever its text mentions", () => {
    expect(detectDocKind({ fileName: "DR-261222-001.md", content: FRONT })).toBe("FRD");
    expect(detectDocKind({ fileName: "dev-request.md", content: "# DR-261217-012 Score\n\ntext" })).toBe("FRD");
  });

  it("knows its file names", () => {
    expect(isDevRequestName("DR-261222-001.md")).toBe(true);
    expect(isDevRequestName("dev-request.md")).toBe(true);
    expect(isDevRequestName("expected-back.md")).toBe(false);
    expect(isDevRequestName("DR-261222-001.xlsx")).toBe(false);
  });
});
