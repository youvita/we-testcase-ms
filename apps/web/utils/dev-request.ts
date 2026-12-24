/**
 * A development request (DR) from WE-ADP Builder. It comes as Markdown in two
 * shapes: "DR-261222-001.md", whose front matter has its id and title, and
 * the "dev-request.md" of its bundle, whose first heading has both.
 *
 * It describes one change, not a product: that is what sets it apart from an
 * FRD here (see the Requirements page's Documents).
 */

const ID = /DR-\d{6}-\d+/;

/** How much of a document says whether it is one. */
export const DEV_REQUEST_HEAD_CHARS = 1500;

export type DevRequest = { id: string; title: string };

/** Its number and title, or null when the text is not a development request. */
export function readDevRequest(content: string): DevRequest | null {
  const head = content.slice(0, DEV_REQUEST_HEAD_CHARS).replace(/\r\n?/g, "\n").trimStart();
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(head);
  if (front) {
    const id = new RegExp(`^id:\\s*["']?(${ID.source})\\b`, "m").exec(front[1]!)?.[1];
    if (!id) return null;
    const title = /^title:\s*(.+)$/m.exec(front[1]!)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2") ?? "";
    return { id, title };
  }
  const heading = new RegExp(`^#\\s*(${ID.source})\\b[ \\t:—-]*(.*)`).exec(head);
  return heading ? { id: heading[1]!, title: heading[2]!.trim() } : null;
}

/** What a document made from it is called when the uploader gave no title. */
export function devRequestTitle(request: DevRequest): string {
  return `${request.id} ${request.title}`.trim().slice(0, 200);
}

/** A file name that says it is one, before its text is read. */
export function isDevRequestName(fileName: string | null | undefined): boolean {
  return /^(DR-\d{6}-\d+|dev-request)\b.*\.(md|markdown)$/i.test(fileName ?? "");
}

/**
 * The Builder writes a request's own labels — headings, table labels, fixed
 * notes — in Korean, whatever language the planner wrote in. Replaced word for
 * word, without AI, so nothing the planner wrote can change meaning: only a
 * whole heading, table cell or line that is exactly a label is touched.
 */
const LABELS: Record<string, string> = {
  // Headings
  "배경 및 목적": "Background and purpose",
  요구사항: "Requirements",
  "제약 및 참고": "Constraints and notes",
  "요청 내용": "Request",
  "요청 원문": "Original request",
  "인터뷰에서 정리한 요구사항": "Requirements from the interview",
  "요구사항 전체": "All requirements",
  "개발 범위": "Development scope",
  "제외 범위": "Out of scope",
  "운영 반영 — 개발 없이 운영자가 처리합니다": "Operations — handled by an operator, without development",
  "범위 밖 — 이 저장소의 시스템 밖입니다": "Outside this repository's system",
  "완료 조건": "Completion conditions",
  "화면 외 구현": "Implementation beyond screens",
  "확인했고 변경 없음": "Checked, no change",
  "화면별 산출물 목록": "Deliverables by screen",
  "전송 정보": "Delivery details",
  "기획자 전달사항": "Notes from the planner",
  "첨부 목록": "Attachments",
  "개발 완료 후 반환": "What to return after development",
  "반환 파일 구조": "Returned file structure",
  // Table labels
  "개발요청서 번호": "Development request number",
  "원본 작업": "Source work",
  시스템: "System",
  "적용 대상": "Applies to",
  "요청 담당": "Requested by",
  "전송 시각": "Sent at",
  "전송 키": "Delivery key",
  "앞 개발요청서": "Previous development request",
  성격: "Type",
  비고: "Notes",
  개발: "Development",
  갈래: "Area",
  대상: "Target",
  "판정 근거": "Reason",
  "개발 완료 요청일": "Development due",
  "운영 배포 요청일": "Production release due",
  // A screen's files
  "현재 운영 화면": "Current screen",
  "이렇게 바꿔 주세요 — 수정한 화면": "Please change to this — updated screen",
  "현재 기능정의서": "Current functional specification",
  "이렇게 바꿔 주세요 — 수정한 기능정의서": "Please change to this — updated functional specification",
  "변경 내용과 화면에 표시한 지시": "What changes, and the instructions marked on the screen",
  // Fixed notes
  "아래는 이번 개발요청의 범위가 아닙니다.": "The following is not in the scope of this development request.",
  "아래는 조사했고 바꿀 것이 없다고 판정한 범위입니다.": "The following was looked into and needs no change.",
  "해당 항목이 없습니다.": "None.",
  "화면 외 구현 항목이 없습니다.": "Nothing to implement beyond screens.",
  "이 개발요청서에는 화면 작업이 없습니다.": "This development request has no screen work.",
  "전달사항이 없습니다.": "No notes.",
  "첨부파일이 없습니다.": "No attachments.",
  "개발 완료 후 `expected-back.md`를 실제 구현 결과로 작성해 반환한다.":
    "After development, fill in `expected-back.md` with what was actually built and return it.",
  "자동 수신 대상으로 처리할 파일과 항목은 `manifest.json`의 규격과 일치해야 한다. 계획에 없던 변경은 `expected-back.md`의 별도 검토 대상으로 신고한다.":
    "Files and items to be received automatically must match the format in `manifest.json`. Report unplanned changes in `expected-back.md` for separate review.",
  "각 반환 파일은 아래 「회신 작성 방법」과 `manifest.json`의 목록을 따른다.":
    "Each returned file follows \"How to write the reply\" and the list in `manifest.json`.",
  "└─ changes/files/<저장소>/<저장소 안 원래 경로>": "└─ changes/files/<repository>/<original path in the repository>",
};

const labels = new Map(Object.entries(LABELS));
const TAGS: Record<string, string> = { "[필수]": "[Required]", "[선택]": "[Optional]" };

function englishLine(line: string): string {
  const whole = labels.get(line.trim());
  if (whole) return line.replace(line.trim(), () => whole);

  const heading = /^(#{1,6}\s+(?:\d+(?:\.\d+)*\.?\s+)?)(.+?)\s*$/.exec(line);
  if (heading) return labels.has(heading[2]!) ? `${heading[1]}${labels.get(heading[2]!)}` : line;

  if (/^\s*\|.*\|\s*$/.test(line)) {
    return line
      .split("|")
      .map((cell) => {
        const label = labels.get(cell.trim());
        return label ? ` ${label} ` : cell;
      })
      .join("|");
  }
  // "- [필수] FR-01 …"
  const tagged = /^(\s*[-*]\s+)(\[[^\]]+\])(.*)$/.exec(line);
  if (tagged && TAGS[tagged[2]!]) return `${tagged[1]}${TAGS[tagged[2]!]}${tagged[3]}`;
  // "  - 화면: new-loan-application-5"
  const screen = /^(\s*[-*]\s+)화면(\s*:.*)$/.exec(line);
  if (screen) return `${screen[1]}Screen${screen[2]}`;
  // "- `screens/WB/…/to-be.html` — 이렇게 바꿔 주세요 — 수정한 화면"
  const file = /^(\s*[-*]\s+`[^`]+` — )(.+?)\s*$/.exec(line);
  if (file && labels.has(file[2]!)) return `${file[1]}${labels.get(file[2]!)}`;
  return line;
}

/** A development request with the Builder's own labels in English; any other text as it is. */
export function englishDevRequest(content: string): string {
  return readDevRequest(content) ? content.split("\n").map(englishLine).join("\n") : content;
}
