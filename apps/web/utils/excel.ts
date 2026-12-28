import type { CasePolarity, Platform, Priority, TestType } from "@prisma/client";

/**
 * Header matching for imported sheets.
 *
 * Organisations keep using their own Excel templates, so column headings vary
 * ("TC ID", "Test Case ID", "Case No."). Each canonical field lists the aliases
 * we accept; matching is case/space/punctuation-insensitive.
 */
export const CANONICAL_FIELDS = [
  "tcId",
  "module",
  "subModule",
  "title",
  "preconditions",
  "steps",
  "expectedResult",
  "testType",
  "polarity",
  "priority",
  "platform",
] as const;

export type CanonicalField = (typeof CANONICAL_FIELDS)[number];

const HEADER_ALIASES: Record<CanonicalField, string[]> = {
  tcId: [
    "tcid",
    "tc",
    "tcno",
    "testcaseid",
    "testid",
    "caseid",
    "caseno",
    "id",
    "no",
    "sn",
    "srno",
    "serialno",
  ],
  module: ["module", "modulename", "feature", "functionality", "component", "screen", "epic", "testactivity", "activity"],
  subModule: ["submodule", "submodulename", "subfeature", "subfunction", "function", "section", "group"],
  title: [
    "testcase",
    "testcasename",
    "testcasetitle",
    "testcasedescription",
    "testscenario",
    "scenario",
    "title",
    "description",
    "testdescription",
    "summary",
    "testname",
  ],
  preconditions: [
    "precondition",
    "preconditions",
    "prerequisite",
    "prerequisites",
    "precondition(s)",
    "setup",
    "given",
  ],
  steps: [
    "steps",
    "teststeps",
    "step",
    "stepstoreproduce",
    "procedure",
    "testprocedure",
    "action",
    "actions",
    "when",
    "stepdescription",
    "teststepdescription",
    "teststep",
  ],
  expectedResult: [
    "expectedresult",
    "expectedresults",
    "expected",
    "expectedoutput",
    "expectedbehaviour",
    "expectedbehavior",
    "then",
    "acceptancecriteria",
  ],
  testType: [
    "testtype",
    "type",
    "testcategory",
    "category",
    "testinglevel",
    "testlevel",
    "kind",
  ],
  polarity: ["posneg", "polarity", "positivenegative", "positiveornegative"],
  priority: [
    "priority",
    "prioritylevel",
    "severity",
    "importance",
    "criticality",
  ],
  platform: ["platform", "device", "os", "environment"],
};

/**
 * TC ID headings that are as often a row counter as an ID ("No", "S/N"). A
 * sheet with both "No" and "Test Case ID" takes the ID from the latter.
 */
const WEAK_TC_ID_ALIASES = new Set(["id", "no", "sn", "srno", "serialno"]);

/** Title headings that, beside another title column, describe the case instead. */
const DESCRIPTION_ALIASES = new Set(["testcasedescription", "description", "testdescription"]);

/** Strip everything but letters and digits so "TC ID" == "tc_id" == "TC-Id". */
export function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Map raw sheet headers onto canonical field names.
 *
 * Returns the mapping plus the headers we could not place, which the import
 * summary shows so QA can see exactly what was ignored.
 */
export function mapHeaders(headers: string[]): {
  mapping: Partial<Record<CanonicalField, number>>;
  mappedColumns: Record<string, string>;
  unmappedColumns: string[];
} {
  const mapping: Partial<Record<CanonicalField, number>> = {};
  const mappedColumns: Record<string, string> = {};
  const unmappedColumns: string[] = [];
  let weakTcIdColumn: number | undefined;

  headers.forEach((rawHeader, index) => {
    const header = (rawHeader ?? "").toString().trim();
    if (!header) return;

    const normalized = normalizeHeader(header);
    if (!normalized) return;

    // A real TC ID heading takes the ID from a row counter ("No") before it.
    if (
      mapping.tcId !== undefined &&
      weakTcIdColumn === mapping.tcId &&
      HEADER_ALIASES.tcId.includes(normalized) &&
      !WEAK_TC_ID_ALIASES.has(normalized)
    ) {
      const weakHeader = Object.keys(mappedColumns).find((key) => mappedColumns[key] === "tcId")!;
      delete mappedColumns[weakHeader];
      unmappedColumns.push(weakHeader);
      mapping.tcId = index;
      mappedColumns[header] = "tcId";
      weakTcIdColumn = undefined;
      return;
    }

    const field = (CANONICAL_FIELDS as readonly CanonicalField[]).find(
      (candidate) => {
        // Already claimed by an earlier column — first match wins so a sheet
        // with both "Description" and "Expected Result" keeps them distinct.
        if (mapping[candidate] !== undefined) return false;
        return HEADER_ALIASES[candidate].includes(normalized);
      },
    );

    if (field === "tcId" && WEAK_TC_ID_ALIASES.has(normalized)) weakTcIdColumn = index;
    // "Test Scenario" then "Test Case Description": the scenario is the
    // title, and the description says what the case sets out to check.
    if (!field && DESCRIPTION_ALIASES.has(normalized) && mapping.title !== undefined && mapping.preconditions === undefined) {
      mapping.preconditions = index;
      mappedColumns[header] = "preconditions";
      return;
    }
    if (field) {
      mapping[field] = index;
      mappedColumns[header] = field;
    } else {
      unmappedColumns.push(header);
    }
  });

  return { mapping, mappedColumns, unmappedColumns };
}

/**
 * Spellings seen in real sheets, normalised the same way headers are (letters
 * and digits only), so "Non-Functional", "non functional" and "nonfunctional"
 * all land on the same value.
 */
const TEST_TYPE_ALIASES: Record<string, TestType> = {
  functional: "FUNCTIONAL",
  function: "FUNCTIONAL",
  func: "FUNCTIONAL",
  positive: "FUNCTIONAL",
  happypath: "FUNCTIONAL",
  smoke: "FUNCTIONAL",
  sanity: "FUNCTIONAL",
  ui: "UI",
  uiux: "UI",
  ux: "UI",
  visual: "UI",
  layout: "UI",
  integration: "INTEGRATION",
  e2e: "INTEGRATION",
  endtoend: "INTEGRATION",
  system: "INTEGRATION",
  regression: "REGRESSION",
  performance: "PERFORMANCE",
  perf: "PERFORMANCE",
  load: "PERFORMANCE",
  stress: "PERFORMANCE",
  security: "SECURITY",
  auth: "SECURITY",
  penetration: "SECURITY",
  pentest: "SECURITY",
  usability: "USABILITY",
  accessibility: "USABILITY",
  a11y: "USABILITY",
  compatibility: "COMPATIBILITY",
  compat: "COMPATIBILITY",
  crossbrowser: "COMPATIBILITY",
  device: "COMPATIBILITY",
};

/**
 * Coerce a spreadsheet test-type cell into the TestType enum.
 *
 * Unrecognised values fall back to FUNCTIONAL rather than failing the row —
 * an unfamiliar label is not a reason to lose a test case. The import summary
 * still reports the column as mapped, so QA can spot-check what landed.
 */
export function parseTestType(value: unknown): TestType {
  if (value === null || value === undefined) return "FUNCTIONAL";
  const key = normalizeHeader(value.toString());
  if (!key) return "FUNCTIONAL";
  return TEST_TYPE_ALIASES[key] ?? "FUNCTIONAL";
}

const POLARITY_ALIASES: Record<string, CasePolarity> = {
  positive: "POSITIVE",
  pos: "POSITIVE",
  happypath: "POSITIVE",
  negative: "NEGATIVE",
  neg: "NEGATIVE",
  abnormal: "NEGATIVE",
  invalid: "NEGATIVE",
  errorhandling: "NEGATIVE",
  edgecase: "NEGATIVE",
  boundary: "NEGATIVE",
};

/**
 * Positive or negative, from a Pos / Neg cell or a Test Type one: many sheets,
 * and those exported while Negative was a test type, say it there. Null when
 * the cell says neither.
 */
export function parsePolarity(value: unknown): CasePolarity | null {
  if (value === null || value === undefined) return null;
  return POLARITY_ALIASES[normalizeHeader(value.toString())] ?? null;
}

const PRIORITY_ALIASES: Record<string, Priority> = {
  critical: "CRITICAL",
  crit: "CRITICAL",
  p0: "CRITICAL",
  blocker: "CRITICAL",
  high: "HIGH",
  hi: "HIGH",
  p1: "HIGH",
  major: "HIGH",
  medium: "MEDIUM",
  med: "MEDIUM",
  normal: "MEDIUM",
  p2: "MEDIUM",
  moderate: "MEDIUM",
  low: "LOW",
  p3: "LOW",
  minor: "LOW",
  trivial: "LOW",
};

/**
 * Coerce a spreadsheet priority cell into the Priority enum.
 *
 * Blank or unrecognised values fall back to MEDIUM — same default as a newly
 * created case in the UI.
 */
export function parsePriority(value: unknown): Priority {
  if (value === null || value === undefined) return "MEDIUM";
  const key = normalizeHeader(value.toString());
  if (!key) return "MEDIUM";
  return PRIORITY_ALIASES[key] ?? "MEDIUM";
}

const PLATFORM_ALIASES: Record<string, Platform> = {
  web: "WEB",
  website: "WEB",
  browser: "WEB",
  desktop: "WEB",
  api: "API",
  restapi: "API",
  rest: "API",
  service: "API",
  backend: "API",
  contract: "API",
  ios: "IOS",
  iphone: "IOS",
  ipad: "IOS",
  apple: "IOS",
  android: "ANDROID",
  androidos: "ANDROID",
};

/**
 * Coerce a spreadsheet platform cell into the Platform enum.
 *
 * Null when the cell is blank or unrecognised: the importer then uses the
 * project's own default platform rather than assuming Web.
 */
export function parsePlatform(value: unknown): Platform | null {
  if (value === null || value === undefined) return null;
  const key = normalizeHeader(value.toString());
  if (!key) return null;
  return PLATFORM_ALIASES[key] ?? null;
}

/**
 * Whether a test-type cell says "API".
 *
 * API used to be a test type. Sheets exported before it became a platform
 * still say so in the Test Type column, and the importer reads that as the
 * platform when the Platform cell does not say otherwise.
 */
export function isApiTestTypeLabel(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  return PLATFORM_ALIASES[normalizeHeader(value.toString())] === "API";
}

/**
 * Normalise a cell into a trimmed string.
 *
 * Excel hands back numbers, dates and booleans as well as strings; multi-line
 * step cells keep their newlines but lose trailing whitespace per line.
 */
export function cellToString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value
    .toString()
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

/** True when every mapped cell in the row is blank. */
export function isRowEmpty(cells: unknown[]): boolean {
  return cells.every((cell) => cellToString(cell) === "");
}
