/**
 * Domain enum values — framework-free source of truth shared by API, UI, and
 * future clients. Prisma schema must stay in sync with these string unions.
 */

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export const ROLES = {
  ADMIN: "ADMIN",
  PO: "PO",
  QA: "QA",
  DEVELOPER: "DEVELOPER",
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export const ROLE_VALUES = Object.values(ROLES) as Role[];

/** An unknown role gets the least access: Developer, which only reads. */
export function toRole(value: string | null | undefined): Role {
  return ROLE_VALUES.includes(value as Role) ? (value as Role) : ROLES.DEVELOPER;
}

// ---------------------------------------------------------------------------
// Execution status
// ---------------------------------------------------------------------------

export const EXECUTION_STATUSES = [
  "PASSED",
  "FAILED",
  "BLOCKED",
  "NOT_RUN",
] as const;

export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

// ---------------------------------------------------------------------------
// Fix status
// ---------------------------------------------------------------------------

export const FIX_STATUS_ALL = [
  "NONE",
  "INVESTIGATING",
  "FIXED",
  "RETESTING",
  "WONT_FIX",
  "NOT_A_BUG",
] as const;

export type FixStatus = (typeof FIX_STATUS_ALL)[number];

/** Settable triage values for filtering (excludes resting NONE). */
export const FIX_STATUSES = [
  "INVESTIGATING",
  "FIXED",
  "RETESTING",
  "WONT_FIX",
  "NOT_A_BUG",
] as const;

export type FixStatusSettable = (typeof FIX_STATUSES)[number];

export const DEV_FIX_STATUSES = [
  "INVESTIGATING",
  "FIXED",
  "WONT_FIX",
  "NOT_A_BUG",
] as const;

export const PROGRESS_FIX_STATUSES = [
  "INVESTIGATING",
  "FIXED",
  "RETESTING",
] as const;

export const CLOSING_FIX_STATUSES = ["WONT_FIX", "NOT_A_BUG"] as const;

export function isClosingFixStatus(fixStatus: FixStatus) {
  return (CLOSING_FIX_STATUSES as readonly string[]).includes(fixStatus);
}

export function isProgressFixStatus(fixStatus: FixStatus) {
  return (PROGRESS_FIX_STATUSES as readonly string[]).includes(fixStatus);
}

// ---------------------------------------------------------------------------
// Test type / priority / project status
// ---------------------------------------------------------------------------

/** What kind of test it is. Positive or negative is apart: see CASE_POLARITIES. */
export const TEST_TYPES = [
  "FUNCTIONAL",
  "UI",
  "INTEGRATION",
  "REGRESSION",
  "PERFORMANCE",
  "SECURITY",
  "USABILITY",
  "COMPATIBILITY",
] as const;

export type TestType = (typeof TEST_TYPES)[number];

export const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

export type Priority = (typeof PRIORITIES)[number];

/** Whether a case checks that something works, or that something is refused. Not a test type. */
export const CASE_POLARITIES = ["POSITIVE", "NEGATIVE"] as const;
export type CasePolarity = (typeof CASE_POLARITIES)[number];
export const CASE_POLARITY_LABELS: Record<CasePolarity, string> = { POSITIVE: "Positive", NEGATIVE: "Negative" };

/**
 * NEGATIVE used to be a test type. A case written then, or by a model that
 * still says so, is a functional one labelled negative.
 */
export function splitNegativeType(value: unknown): unknown {
  if (!value || typeof value !== "object" || !("testType" in value) || value.testType !== "NEGATIVE") return value;
  const polarity = "polarity" in value ? value.polarity : null;
  return { ...value, testType: "FUNCTIONAL", polarity: polarity ?? "NEGATIVE" };
}

/**
 * Where a case is tested. Not a test type: an API case can be functional,
 * negative or security. iOS and Android are separate on purpose — behaviour
 * and automation tooling differ between them.
 */
export const PLATFORMS = ["WEB", "API", "IOS", "ANDROID"] as const;

export type Platform = (typeof PLATFORMS)[number];

/**
 * Which site a Web case opens: the public Web site or the Admin site. Each
 * has its own base URL on the run environment.
 */
export const WEB_SITES = ["WEB", "ADMIN"] as const;

export type WebSite = (typeof WEB_SITES)[number];

export const WEB_SITE_LABELS: Record<WebSite, string> = {
  WEB: "Web",
  ADMIN: "Admin",
};

export const PROJECT_STATUSES = [
  "PLANNING",
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "ARCHIVED",
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const EXCEL_REPORT_SCOPES = ["summary", "cases", "failed"] as const;
export type ExcelReportScope = (typeof EXCEL_REPORT_SCOPES)[number];

// ---------------------------------------------------------------------------
// Requirements & AI
// ---------------------------------------------------------------------------

export const REQUIREMENT_DOC_KINDS = ["PRD", "FRD", "OTHER"] as const;
export type RequirementDocKind = (typeof REQUIREMENT_DOC_KINDS)[number];

export const REQUIREMENT_CHANGES = ["ADDED", "CHANGED", "UNCHANGED", "MISSING"] as const;
export type RequirementChange = (typeof REQUIREMENT_CHANGES)[number];

export const REQUIREMENT_STATUSES = ["ACTIVE", "REMOVED"] as const;
export type RequirementStatus = (typeof REQUIREMENT_STATUSES)[number];

export const AI_JOB_KINDS = [
  "EXTRACT_REQUIREMENTS",
  "GENERATE_TEST_CASES",
  "WRITE_SCRIPT",
  "TRIAGE_FAILURE",
  "EXPLORE_APP",
  "GENERATE_FRD",
  "SUGGEST_CASE_UPDATE",
  "DRAFT_IA",
  "LINK_CASES_TO_IA",
  "CHECK_IMPACT",
  "SUGGEST_KEY_CASES",
  "CHECK_COVERAGE",
] as const;
export type AiJobKind = (typeof AI_JOB_KINDS)[number];

/** Where one point of a document stands: QA has to write a test, a test case checks it, or it needs none. */
export const COVERAGE_STATUSES = ["NEEDS_TEST", "COVERED", "NOT_NEEDED"] as const;
export type CoverageStatus = (typeof COVERAGE_STATUSES)[number];
export const COVERAGE_STATUS_LABELS: Record<CoverageStatus, string> = {
  NEEDS_TEST: "Needs a test",
  COVERED: "Covered",
  NOT_NEEDED: "Not needed",
};

/** How an AI job ended, as its history filters it: cancelled is a failure a person caused. */
export const AI_JOB_OUTCOMES = ["ACTIVE", "SUCCEEDED", "FAILED", "CANCELLED"] as const;
export type AiJobOutcome = (typeof AI_JOB_OUTCOMES)[number];

/** The levels of an IA, as the IA template names them: Module > Feature > Sub-feature > Sub-feature L2. */
export const IA_LEVELS = ["MODULE", "FEATURE", "SUB_FEATURE", "SUB_FEATURE_L2"] as const;
export type IaLevel = (typeof IA_LEVELS)[number];

export const IA_LEVEL_LABELS: Record<IaLevel, string> = {
  MODULE: "Module",
  FEATURE: "Feature",
  SUB_FEATURE: "Sub-feature",
  SUB_FEATURE_L2: "Sub-feature L2",
};

/** The IA template's Change Type: what this release does to the item. */
/**
 * The IA template's Change Type list. "Removed" and "Cancelled" both mean
 * there is nothing left to test: a Removed item stays in the IA as a record
 * of the release, a Cancelled row in a sheet is left out of it on import.
 */
export const IA_CHANGE_TYPES = ["New", "Updated", "Removed", "Bug Fix", "Cancelled"] as const;
/** The IA sheet's Priority column; a feature or sub-feature has one, a module none. */
export const IA_PRIORITIES = ["High", "Medium", "Low"] as const;

/** An IA item's text fields, in the IA template's column order (after Change Type). */
export const IA_TEXT_FIELDS = [
  "name",
  "changeType",
  "description",
  "navigationPath",
  "steps",
  "nextScreen",
  "rules",
  "userRole",
  "priority",
  "openQuestions",
] as const;
export type IaTextField = (typeof IA_TEXT_FIELDS)[number];

/** Each field's column on the IA template. */
export const IA_FIELD_LABELS: Record<IaTextField, string> = {
  name: "Name",
  changeType: "Change Type",
  description: "Description / Business Purpose",
  navigationPath: "Navigation Path",
  steps: "Steps / User Actions & Expected Result / System Behavior",
  nextScreen: "Next Screen / Page / Dialog",
  rules: "Business Rules / Validation & Exceptions / Error / Empty States",
  userRole: "User Role",
  priority: "Priority",
  openQuestions: "Open Questions / Acceptance Notes",
};

export const IA_VERSION_STATUSES = ["PROPOSED", "APPLIED", "DISCARDED"] as const;
export type IaVersionStatus = (typeof IA_VERSION_STATUSES)[number];

export const IA_VERSION_ORIGINS = ["AI", "EXCEL", "MANUAL"] as const;
export type IaVersionOrigin = (typeof IA_VERSION_ORIGINS)[number];

export const AI_JOB_STATUSES = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

export const DRAFT_STATUSES = ["PENDING", "ACCEPTED", "REJECTED"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

/** How many cases to ask for per requirement. */
export const GENERATION_DEPTHS = ["essential", "thorough"] as const;

/** How a test case was made — the database's TestCaseOrigin. */
export const TEST_CASE_ORIGINS = ["MANUAL", "IMPORT", "COPY", "ASSISTANT", "REQUIREMENTS", "EXPLORE"] as const;
export type TestCaseOrigin = (typeof TEST_CASE_ORIGINS)[number];

/**
 * Where a test case came from, as the list filters it: how it was made, or
 * "earlier" for cases made before that was recorded (written or imported).
 */
export const TEST_CASE_SOURCES = ["manual", "import", "copy", "assistant", "requirements", "explore", "earlier"] as const;
export type TestCaseSource = (typeof TEST_CASE_SOURCES)[number];

export const TEST_CASE_SOURCE_LABELS: Record<TestCaseSource, string> = {
  manual: "Written by hand",
  import: "Imported from Excel",
  copy: "Copied from another project",
  assistant: "From Ask AI",
  requirements: "AI, from requirements",
  explore: "AI, from exploring the app",
  earlier: "Written or imported earlier",
};

/** The source of a case made this way; null (not recorded) is "earlier". */
export function sourceOfOrigin(origin: TestCaseOrigin | null): TestCaseSource {
  return origin ? (origin.toLowerCase() as TestCaseSource) : "earlier";
}

/** The origin a source filters on; null for "earlier". */
export function originOfSource(source: TestCaseSource): TestCaseOrigin | null {
  return source === "earlier" ? null : (source.toUpperCase() as TestCaseOrigin);
}

/** What wrote a draft waiting in Review drafts. */
export type DraftSource = Extract<TestCaseSource, "requirements" | "explore" | "assistant">;

/** AI models a person can pick for a job; the bridge takes these aliases. */
export const AI_MODELS = ["sonnet", "opus", "haiku"] as const;
export type AiModel = (typeof AI_MODELS)[number];

export const AI_MODEL_LABELS: Record<AiModel, { label: string; hint: string }> = {
  sonnet: { label: "Sonnet", hint: "Balanced — the default" },
  opus: { label: "Opus", hint: "Most capable, slower; uses more of your plan" },
  haiku: { label: "Haiku", hint: "Fastest, for simple flows" },
};
export type GenerationDepth = (typeof GENERATION_DEPTHS)[number];

// ---------------------------------------------------------------------------
// Automation
// ---------------------------------------------------------------------------

export const TEST_RUN_STATUSES = [
  "QUEUED",
  "RUNNING",
  "PASSED",
  "FAILED",
  "ERROR",
  "CANCELLED",
] as const;
export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];

export const RUN_ITEM_STATUSES = [
  "QUEUED",
  "PASSED",
  "FAILED",
  "ERROR",
  "SKIPPED",
] as const;
export type RunItemStatus = (typeof RUN_ITEM_STATUSES)[number];

export const TEST_RUN_PURPOSES = ["RUN", "SCRIPT_CHECK"] as const;
export type TestRunPurpose = (typeof TEST_RUN_PURPOSES)[number];

/** How Claude reads a failed automated result. */
export const TRIAGE_CATEGORIES = [
  "product_bug",
  "script_issue",
  "environment",
  "unclear",
] as const;
export type TriageCategory = (typeof TRIAGE_CATEGORIES)[number];

/** Platforms the runner can execute today. Mobile needs device tooling. */
export const AUTOMATABLE_PLATFORMS = ["WEB", "API"] as const;

export function isAutomatablePlatform(platform: Platform): boolean {
  return (AUTOMATABLE_PLATFORMS as readonly string[]).includes(platform);
}

/** One of a run environment's base URLs, by what it is for. */
export type BaseUrlKind = "Web" | "Admin" | "API";

/** Which base URL a case opens: API, or the Web or Admin site of a Web case. */
export function baseUrlKind(testCase: { platform: Platform; site?: WebSite | null }): BaseUrlKind {
  if (testCase.platform === "API") return "API";
  return testCase.site === "ADMIN" ? "Admin" : "Web";
}

/** That base URL in an environment; null when it is not set. */
export function environmentBaseUrl(
  env: { webBaseUrl: string | null; apiBaseUrl: string | null; adminBaseUrl: string | null },
  kind: BaseUrlKind,
): string | null {
  return kind === "API" ? env.apiBaseUrl : kind === "Admin" ? env.adminBaseUrl : env.webBaseUrl;
}

/** Titles that read like a sign-in, in the languages these projects use. */
// "Login", "log in", "logs in", "logging in", "sign-in", "signs in"… as
// whole words, so "design in" or "blogging" do not count.
const SIGN_IN_TITLE = /\b(log|sign)(s|ging|ged|ing|ed)?[\s-]?in\b|đăng nhập|ចូល|로그인/i;

/** Whether a case's title says it signs in — "Login succeeds with a valid account". */
export function looksLikeSignIn(title: string): boolean {
  return SIGN_IN_TITLE.test(title);
}

/**
 * How fast to drive the browser when someone is watching: none, then a pause
 * between actions long enough to follow.
 */
export const RUN_SPEEDS = { normal: 0, slow: 500, slower: 1200 } as const;
export type RunSpeed = keyof typeof RUN_SPEEDS;

/** Which cases a new run takes. */
export const RUN_SCOPES = ["all", "failed", "module", "cases"] as const;
export type RunScope = (typeof RUN_SCOPES)[number];

/**
 * "FR-012" → "FR-012", "3.2.1 Login" → "3.2.1-LOGIN". Safe inside a TC ID.
 * An API endpoint keeps its method and its fixed path segments only:
 * "PATCH /customers/{account_no}" → "PATCH-CUSTOMERS".
 */
export function tcIdStem(code: string): string {
  const endpoint = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\s+(\/\S*)/i.exec(code.trim());
  const source = endpoint
    ? [endpoint[1], ...endpoint[2]!.split("/").filter((segment) => segment && !segment.includes("{"))].join(" ")
    : code;
  return (
    source
      .toUpperCase()
      .replace(/[^A-Z0-9.]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "AI"
  );
}

/**
 * What someone typed as a TC ID prefix, made safe: "tc-login-" → "LOGIN".
 * Null when nothing is left, meaning "the default".
 */
export function normalizeTcIdPrefix(input: string | null | undefined): string | null {
  // "TC-" in front and a "-##" placeholder behind are not part of it.
  const stem = (input ?? "").trim().replace(/^TC[-\s]+/i, "").replace(/[-\s#]+$/, "");
  if (!stem) return null;
  const safe = tcIdStem(stem);
  return safe === "AI" && !/^ai$/i.test(stem) ? null : safe;
}

/**
 * The prefix a draft gets unless someone changes it: its first
 * requirement's code, or else its module — "Login" → TC-LOGIN-01.
 */
export function defaultTcIdPrefix(moduleName: string, requirementCode?: string | null): string {
  return tcIdStem(requirementCode || moduleName);
}
