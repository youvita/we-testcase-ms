import { describe, expect, it } from "vitest";

import { detectDocKind } from "./document-kind";
import { devRequestTitle, englishDevRequest, isDevRequestName, readDevRequest } from "./dev-request";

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

  it("puts the Builder's labels in English and leaves the planner's words alone", () => {
    const text = `# DR-261224-003 Branch search

| 시스템 | WB |
| # | 요구사항 | 성격 | 비고 |
| 1 | 지점 이름으로 검색한다 | 개발 | — |

## 5. 완료 조건

- [필수] FR-01 지점 요구사항을 저장한다
  - 화면: new-loan-application-5
- \`screens/WB/a/to-be.html\` — 이렇게 바꿔 주세요 — 수정한 화면
해당 항목이 없습니다.
### 지점 완료 조건`;
    expect(englishDevRequest(text)).toBe(`# DR-261224-003 Branch search

| System | WB |
| # | Requirements | Type | Notes |
| 1 | 지점 이름으로 검색한다 | Development | — |

## 5. Completion conditions

- [Required] FR-01 지점 요구사항을 저장한다
  - Screen: new-loan-application-5
- \`screens/WB/a/to-be.html\` — Please change to this — updated screen
None.
### 지점 완료 조건`);
    // Only development requests: another Korean document keeps its headings.
    expect(englishDevRequest("# 대출 FRD\n\n## 요구사항")).toBe("# 대출 FRD\n\n## 요구사항");
  });
});
