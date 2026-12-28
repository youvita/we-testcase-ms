import type {
  CasePolarity,
  AiJobKind,
  AiJobStatus,
  CoverageStatus,
  DraftStatus,
  ExecutionStatus,
  IaLevel,
  IaTextField,
  IaVersionOrigin,
  IaVersionStatus,
  Platform,
  Priority,
  ProjectStatus,
  RequirementChange,
  RequirementDocKind,
  RequirementStatus,
  Role,
  RunItemStatus,
  DraftSource,
  TestRunPurpose,
  TestRunStatus,
  TestType,
  TriageCategory,
  WebSite,
} from "./enums";

/** Counts of test cases by execution status, plus derived totals. */
export type StatusBreakdown = {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  notRun: number;
  /** Executed = total - notRun. */
  executed: number;
  /** Percentage of cases with any result, 0–100, rounded. */
  executionRate: number;
  /** Passed / executed, 0–100, rounded. 0 when nothing has been executed. */
  passRate: number;
};

export type ModuleProgress = StatusBreakdown & {
  moduleId: string;
  moduleName: string;
};

export type DailyExecutionPoint = {
  /** ISO date, YYYY-MM-DD. */
  date: string;
  passed: number;
  failed: number;
  blocked: number;
  total: number;
};

export type Paginated<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type ImportRowError = {
  /** 1-based row number in the source sheet, including the header row. */
  row: number;
  tcId: string | null;
  reason: string;
};

export type ImportSummary = {
  fileName: string;
  sheetName: string;
  rowsRead: number;
  created: number;
  updated: number;
  skippedEmpty: number;
  duplicatesInFile: number;
  modulesCreated: string[];
  /** Platforms the sheet used that the project had not enabled — now added. */
  platformsAdded: Platform[];
  errors: ImportRowError[];
  mappedColumns: Record<string, string>;
  unmappedColumns: string[];
};

/**
 * What importing a file *would* do, computed without writing anything.
 */
export type ImportPreview = {
  fileName: string;
  sheetName: string;
  rowsRead: number;
  testCases: number;
  modules: number;
  newModules: number;
  /** Platforms the import will add to the project. */
  platformsAdded: Platform[];
  duplicates: number;
  duplicatesInFile: number;
  newCases: number;
  skippedEmpty: number;
  warnings: number;
  unmappedColumns: string[];
  estimatedSeconds: number;
};

/** User payload safe for clients — never includes auth secrets. */
export type PublicUserDto = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: Role;
  isActive: boolean;
  createdAt: string | Date;
};

export type StatusFilterValue = ExecutionStatus | "ALL";
export type TestTypeFilterValue = TestType | "ALL";
export type PriorityFilterValue = Priority | "ALL";
export type ProjectStatusFilterValue = ProjectStatus | "ALL";

/** Shared JSON envelope for REST responses. */
export type ApiSuccess<T> = { ok: true; data: T };
export type ApiFailure = {
  ok: false;
  error: string;
  fieldErrors?: Record<string, string[]>;
};
export type ApiResult<T> = ApiSuccess<T> | ApiFailure;

// ---------------------------------------------------------------------------
// Requirements & AI
// ---------------------------------------------------------------------------

export type ClaudeConnectionStatus = {
  /** False when the server has no bridge configured — nothing to connect to. */
  aiConfigured: boolean;
  connected: boolean;
  /** Last four characters of the token. The token itself never leaves the server. */
  tokenHint: string | null;
  connectedAt: string | null;
};

export type AiJobDto = {
  id: string;
  kind: AiJobKind;
  status: AiJobStatus;
  progressDone: number;
  progressTotal: number;
  summary: string | null;
  error: string | null;
  docId: string | null;
  /**
   * What the job worked on: the requirements it drafted for, the document it
   * read, or the environment and pages it explored. A later job whose targets
   * include all of these did the same work again. Empty for other kinds.
   */
  targets: string[];
  /** What the job produced, e.g. ScriptWritingResult for WRITE_SCRIPT. */
  result: unknown;
  createdAt: string;
  finishedAt: string | null;
  createdBy: { id: string; name: string };
};

/** A page of AI job history, with what its filters can offer. */
export type AiJobHistoryDto = {
  jobs: AiJobDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Failures on this page that a later run of the same work did successfully. */
  fixedIds: string[];
  /** Failures on this page already started again, whatever came of it. */
  supersededIds: string[];
  /** Everyone who has started one of these jobs, and the kinds there are. */
  people: { id: string; name: string }[];
  kinds: AiJobKind[];
};

export type RequirementDocDto = {
  id: string;
  title: string;
  kind: RequirementDocKind;
  fileName: string | null;
  charCount: number;
  requirementCount: number;
  /** 1 until a new version is uploaded. */
  version: number;
  /** An uploaded Swagger / OpenAPI spec or Postman collection. */
  isApiSpec: boolean;
  /** Filled in from the IA template: its screens can be shown as a storyboard. */
  hasStoryboard: boolean;
  /** The IA was generated from it: its requirements are the IA's items, not read from it. */
  iaSource: boolean;
  /** Written from the project's IA, on the IA tab; not uploaded. */
  iaManaged: boolean;
  /** A development request from WE-ADP Builder: its number ("DR-261222-001"). */
  devRequestId: string | null;
  /** Suggestions of its latest impact check still to review; null when never checked. */
  impactOpen: number | null;
  /** Of the points its latest coverage check found, how many test cases fully cover, without those that need none; null when never checked. */
  coverage: { covered: number; total: number } | null;
  /** The feature folder it is kept in; null for none. */
  folder: string | null;
  createdAt: string;
  /** When its current version was uploaded, and by whom. */
  versionAt: string;
  versionBy: { id: string; name: string } | null;
  createdBy: { id: string; name: string };
};


/** One version of a document, for its history. */
export type RequirementDocVersionDto = {
  version: number;
  current: boolean;
  fileName: string | null;
  charCount: number;
  uploadedAt: string;
  uploadedBy: { id: string; name: string } | null;
};

/** A requirement's text as an earlier version of its document had it. */
export type RequirementSnapshot = {
  code: string;
  title: string;
  section: string | null;
  description: string | null;
  acceptanceCriteria: string | null;
};

export type RequirementDto = {
  id: string;
  code: string;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  openQuestions: string | null;
  section: string | null;
  docId: string;
  docTitle: string;
  /** The document's current version; `change` is what that version did. */
  docVersion: number;
  status: RequirementStatus;
  /**
   * What the document's current version did to it, once that version has been
   * read and compared with the one before; null otherwise.
   */
  change: RequirementChange | null;
  /** Its text before the current version changed it, when `change` is CHANGED. */
  previous: RequirementSnapshot | null;
  /** An earlier requirement this one may replace under a new code; QA decides. */
  possibleMatch: { id: string; code: string; title: string } | null;
  /** `needsCheck`: its requirement changed since QA last confirmed the case still holds. */
  testCases: { id: string; tcId: string; status: ExecutionStatus; needsCheck: boolean }[];
  /** Pending AI drafts that would cover this requirement. */
  pendingDraftCount: number;
  /** When the PO confirmed its text, and who; null while not. */
  verifiedAt: string | null;
  verifiedBy: { id: string; name: string } | null;
};


/** One entry under the bell in the top bar. */
export type NotificationDto = {
  id: string;
  kind: "QUESTION_ASKED" | "QUESTION_ANSWERED" | "QUESTION_REPLIED" | "COMMENT_REPLIED" | "COMMENT_POSTED" | "COMMENT_MENTIONED" | "REQUIREMENTS_TO_VERIFY";
  createdAt: string;
  readAt: string | null;
  actor: { id: string; name: string };
  /** What it is about, as a person reads it: "TC-POST-AUTH-TOKEN-01", a requirement code, a draft's title. */
  subject: string;
  /** Where to open it. */
  href: string;
  /** The start of the question or the answer. */
  excerpt: string;
};

/** A question for the PO about a requirement or a review draft. */
export type PoQuestionDto = {
  id: string;
  body: string;
  createdAt: string;
  requirementId: string | null;
  draftId: string | null;
  asker: { id: string; name: string; image: string | null };
  /** One PO, or null when every PO was asked. */
  questionTo: { id: string; name: string } | null;
  /** The PO's answers and QA's follow-ups, oldest first. */
  replies: {
    id: string;
    body: string;
    createdAt: string;
    /** `isPo`: written by a PO or an admin — an answer rather than a follow-up. */
    author: { id: string; name: string; image: string | null; isPo: boolean };
  }[];
  /**
   * Who has the next word: "waiting" for the PO (nothing yet, or QA wrote
   * last), "answered" by the PO last, or "resolved" by either side.
   */
  status: "waiting" | "answered" | "resolved";
  resolvedAt: string | null;
  resolvedBy: { id: string; name: string } | null;
};

export type NotificationList = { items: NotificationDto[]; unread: number };

export type TestCaseDraftDto = {
  id: string;
  status: DraftStatus;
  moduleName: string;
  subModule: string | null;
  title: string;
  preconditions: string | null;
  steps: string | null;
  expectedResult: string | null;
  /** What the PO still has to confirm, one per line ("- …"). */
  openQuestions: string | null;
  testType: TestType;
  /** Positive or negative; null when not labelled. */
  polarity: CasePolarity | null;
  priority: Priority;
  platform: Platform;
  /** `verified`: the PO confirmed it; a draft becomes a case only once all are. */
  requirements: { id: string; code: string; title: string; verified: boolean }[];
  /** The TC ID prefix chosen in review; null for the default. */
  tcIdPrefix: string | null;
  /** The prefix it gets otherwise: its requirement's code, or its module. */
  defaultTcIdPrefix: string;
  /**
   * The AI run that wrote it. `runId` is null when that run is gone; `detail`
   * names what it read — the documents, or the pages explored.
   */
  source: { kind: DraftSource; runId: string | null; runAt: string; detail: string };
  createdAt: string;
};

export type DraftReviewResult = {
  accepted: { draftId: string; testCaseId: string; tcId: string }[];
  rejected: number;
  skipped: number;
};

// ---------------------------------------------------------------------------
// Automation
// ---------------------------------------------------------------------------

/** A test case in its project's Trash. */
export type TrashedTestCase = {
  id: string;
  tcId: string;
  title: string;
  platform: Platform;
  /** Its last result before it was deleted. */
  status: ExecutionStatus;
  moduleName: string;
  subModule: string | null;
  deletedAt: string;
  deletedByName: string | null;
  /** Results recorded on it — what deleting it forever would lose. */
  executions: number;
};

/** Which part of an environment a variable is for; null for shared. */
export type RunVariableGroup = "WEB" | "ADMIN" | "API";

export type RunVariableDto = {
  key: string;
  group: RunVariableGroup | null;
  /** Null for a secret — the value stays on the server. */
  value: string | null;
  secret: boolean;
  /**
   * Nothing is stored — e.g. a secret blanked when the environment was copied
   * to another project. Scripts would read "" for it.
   */
  empty: boolean;
};

export type RunEnvironmentDto = {
  id: string;
  name: string;
  webBaseUrl: string | null;
  apiBaseUrl: string | null;
  /** Base URL of the Admin site, for Web cases whose site is Admin. */
  adminBaseUrl: string | null;
  /** Where Web work starts, e.g. "/kh/login"; null means "/". */
  startPath: string | null;
  /** Where Admin-site work starts; null means "/". */
  adminStartPath: string | null;
  variables: RunVariableDto[];
  /** The project's default: listed first, so pickers preselect it. */
  isDefault: boolean;
};

/** What importing an environments file did. */
export type RunEnvironmentImportResult = {
  added: string[];
  /** Left as they are: the project already has an environment of that name. */
  skipped: string[];
  /** Secrets the file had no value for, to fill in by hand. */
  blankSecrets: { environment: string; key: string }[];
};

export type TestRunDto = {
  id: string;
  /** Null once the environment is deleted. */
  environmentId: string | null;
  /** Null for script checks. */
  number: number | null;
  /** "K7Q3P", shown as "Run #K7Q3P". Null for script checks. */
  code: string | null;
  purpose: TestRunPurpose;
  status: TestRunStatus;
  environmentName: string;
  recordResults: boolean;
  /** The scenario it ran (e.g. "Smoke test"), kept after the scenario is deleted. */
  scenarioName: string | null;
  liveView: boolean;
  slowMoMs: number;
  inOrder: boolean;
  /** The case that signed in before each Web case, if one did. */
  setupTcId: string | null;
  /** Signed in once and shared, rather than before each case. */
  signInOnce: boolean;
  total: number;
  passed: number;
  failed: number;
  errored: number;
  skipped: number;
  error: string | null;
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdBy: { id: string; name: string };
};

export type TestRunItemDto = {
  id: string;
  status: RunItemStatus;
  position: number;
  durationMs: number | null;
  error: string | null;
  log: string | null;
  code: string;
  /** Null for an exploration, which visits pages before any case exists. */
  testCase: { id: string; tcId: string; title: string; platform: Platform } | null;
  /** Served at /api/run-items/:id/artifacts/:index. */
  artifacts: RunArtifactDto[];
  executionId: string | null;
  triage: RunTriageDto | null;
  /** The case's script as it is now — to tell whether a fix was applied. */
  currentCode: string | null;
  /** The script was a draft: a failure here was not recorded on the case. */
  draft: boolean;
  /** HTTP errors and failed requests seen during the test. */
  failedRequests: FailedRequest[];
};

/**
 * "snapshot" is Playwright's text outline of the page when the test ended:
 * every field and button with its role and name. Claude reads it to find
 * what is actually on the page.
 */
export type RunArtifactKind = "screenshot" | "video" | "trace" | "snapshot" | "network" | "requests";

/**
 * One call a script made through \`request\`, as the runner recorded it in the
 * "requests" artifact. Secret values are masked and bodies cut short.
 */
export type ApiCall = {
  method: string;
  url: string;
  /** Null when there was no response (refused, timed out). */
  status: number | null;
  statusText: string;
  /** When it was sent (ISO). Absent from runs before it was recorded. */
  startedAt?: string;
  durationMs: number;
  /** The script's headers, lower-cased, credentials hidden. Absent from older runs. */
  requestHeaders?: Record<string, string>;
  requestBody: string | null;
  /** Absent from older runs. */
  responseHeaders?: Record<string, string>;
  responseType: string | null;
  responseBody: string | null;
};

/**
 * A request that went wrong during a test — an HTTP error status, or no
 * response at all. The runner records them as the "network" artifact.
 */
export type FailedRequest = {
  method: string;
  url: string;
  /** Null when there was no response (refused, timed out, aborted). */
  status: number | null;
  statusText: string;
};

/** Another case whose passing script Claude was shown as an example. */
export type ScriptReference = { testCaseId: string; tcId: string; title: string };

export type RunTriageDto = {
  category: TriageCategory;
  summary: string;
  explanation: string;
  /** A corrected script, when the script is at fault. */
  fixedCode: string | null;
  /** A ready-to-file report, when the product is at fault. */
  bugReport: {
    title: string;
    steps: string;
    expected: string;
    actual: string;
  } | null;
  /** Other cases' passing scripts Claude compared this one with; absent on older triages. */
  references?: ScriptReference[];
  triagedAt: string;
};

/** One case of a script-writing batch, for the progress panel. */
export type ScriptJobRow = {
  jobId: string;
  batchId: string | null;
  status: AiJobStatus;
  progressDone: number;
  progressTotal: number;
  outcome: ScriptWritingResult["outcome"] | null;
  saved: boolean;
  error: string | null;
  createdAt: string;
  testCase: { id: string; tcId: string; title: string } | null;
};

export type ScriptBatchResult = {
  batchId: string;
  queued: { tcId: string }[];
  skipped: { tcId: string; reason: string }[];
};

/** What an EXPLORE_APP job leaves in `AiJobDto.result`. */
export type ExploreAppResult = {
  pages: { url: string; title: string }[];
  drafted: number;
  /** Things Claude noticed on the pages that are not test cases. */
  observations: string[];
  runId: string | null;
};

/** What a SUGGEST_CASE_UPDATE job leaves in `AiJobDto.result`. */
export type CaseUpdateSuggestion = {
  preconditions: string;
  steps: string;
  expectedResult: string;
  openQuestions: string;
  /** One line: what changed, and why, from the answer. */
  summary: string;
  /** Behaviour the answer adds that this case cannot cover, for a new case. */
  newCaseIdea: string | null;
};

/** The parts of a test case an impact check may rewrite. */
export type ImpactText = {
  title: string;
  preconditions: string;
  steps: string;
  expectedResult: string;
};

/** One thing a document changes about the test cases, for QA to decide. */
export type ImpactItemDto = {
  id: string;
  /** Rewrite a case, drop one the document makes obsolete, or add a scenario nothing covers. */
  action: "UPDATE" | "REMOVE" | "ADD";
  /** The case it is about; null for ADD. */
  testCaseId: string | null;
  tcId: string | null;
  /** Its module and sub-module, or where the new one would go. */
  place: string;
  /** ADD: its TC ID will be this and the next free number, "TC-2.2.1-". */
  tcIdStart: string | null;
  reason: string;
  /** The case as it was when checked; null for ADD. */
  before: ImpactText | null;
  /** What it would become; null for REMOVE. */
  after: ImpactText | null;
  /** What the document leaves open for this case: added to its open questions. */
  questions: string[];
  /** Codes of the document's requirements it would verify. */
  requirementCodes: string[];
  decision: { action: "ACCEPTED" | "SKIPPED"; byName: string; at: string } | null;
  /** The case was edited since it was checked, or is gone: the suggestion no longer fits. */
  stale: "CHANGED" | "GONE" | null;
};

/** Where checking a document against the project's test cases stands. */
export type DocImpactDto = {
  docTitle: string;
  docVersion: number;
  /** Test cases in the project now. */
  caseCount: number;
  /** The latest check, running or not. */
  job: AiJobDto | null;
  /** The latest finished check, whose suggestions are shown. */
  review: {
    jobId: string;
    docVersion: number;
    finishedAt: string;
    /** Every case it looked at. */
    checked: { tcId: string; title: string }[];
    items: ImpactItemDto[];
  } | null;
};

export type ImpactDecisionResult = {
  accepted: number;
  /** Of the accepted new cases, those that are test cases now; the others wait in Test case drafts. */
  created: number;
  skipped: number;
  /** Left alone: decided already, or the case changed since the check. */
  left: number;
};

/** One thing a document says that can be tested, and the cases that check it. */
export type CoveragePointDto = {
  id: string;
  /** The document's own heading or number for it; null when it has none. */
  section: string | null;
  text: string;
  /** The document's exact words; null when the AI's quote is not in the document. */
  quote: string | null;
  status: CoverageStatus;
  /** NEEDS_TEST: what no case checks yet, when some check a part of it. */
  missing: string;
  /** Suggestions of the same check still to decide that would check it, or more of it. */
  suggested: number;
  /** The same, accepted and now waiting in Test case drafts. */
  drafted: number;
  /** A person's own answer, which counts over the AI's. */
  decision: { action: "LINKED" | "NOT_NEEDED" | "NEEDS_TEST"; byName: string; at: string } | null;
  /** NOT_NEEDED by the AI: why only a developer can check it. */
  developerOnly: string | null;
  testCases: {
    id: string;
    tcId: string;
    title: string;
    status: ExecutionStatus;
    platform: Platform;
    /** It checks the whole point; otherwise only a part of it. */
    full: boolean;
    /** Its text was edited since the check, so the match may no longer hold. */
    edited: boolean;
    /** A person linked it to this point. */
    linked: boolean;
  }[];
};

/** Where matching a document's points with the test cases stands. */
export type DocCoverageDto = {
  docTitle: string;
  docVersion: number;
  /** Test cases in the project now. */
  caseCount: number;
  /** Drafts still to review: not counted as covering anything. */
  pendingDrafts: number;
  /** The latest check, running or not. */
  job: AiJobDto | null;
  /** The latest finished check. */
  report: {
    /** The check a decision on one of its points is for. */
    jobId: string;
    docVersion: number;
    finishedAt: string;
    /** How many cases it read. */
    checked: number;
    /** Cases added since, which it did not read. */
    added: number;
    points: CoveragePointDto[];
  } | null;
};

/** What a WRITE_SCRIPT job leaves in `AiJobDto.result`. */
export type ScriptWritingResult = {
  testCaseId: string;
  /**
   * passed      — the script ran green against the environment
   * product_bug — the script reaches the check and the product fails it
   * needs_info  — Claude cannot go further without something only QA knows
   * failing     — still failing after every attempt
   */
  outcome: "passed" | "product_bug" | "needs_info" | "failing";
  code: string;
  notes: string;
  /** The script check running right now, so the page can show it live. */
  currentRunId?: string | null;
  /** Saved on the case without review — only ever for a script that passed. */
  saved?: boolean;
  /** Its pass, reported on the case as its result ("Save script & report result"). */
  recordedExecutionId?: string;
  /** Other cases' passing scripts given to Claude as examples; absent on older jobs. */
  references?: ScriptReference[];
  /**
   * The scenario the tries ran in: this case is step `step` of `total`, and
   * `before` ran first in each try (those without a script were left out).
   */
  scenario?: {
    id: string;
    name: string;
    step: number;
    total: number;
    before: (ScriptReference & { hasScript: boolean })[];
  };
  attempts: {
    code: string;
    runId: string;
    status: RunItemStatus;
    error: string | null;
    /** How long its run took. */
    durationMs?: number | null;
    /** Claude's one line on what this version changed; absent on older tries. */
    change?: string;
    /** The earlier try a continued round picked up from, not one of its own. */
    earlier?: boolean;
  }[];
};

export type RunArtifactDto = {
  index: number;
  kind: RunArtifactKind;
  fileName: string;
  mimeType: string;
  size: number;
};

export type TestRunDetailDto = TestRunDto & { items: TestRunItemDto[] };

// --- Runner protocol (apps/runner ↔ /api/runner/*) ------------------------

export type RunnerJob = {
  /** `label` is "Run #12" or "Script check", for logs. */
  run: {
    id: string;
    label: string;
    projectName: string;
    /** Pause between browser actions, in ms. */
    slowMoMs: number;
    /** One test at a time, in file order. */
    inOrder: boolean;
    /**
     * Sign in once for the run: each Web item's code opens with the sign-in
     * case's script ("// ---- Sign in first: TC-… ----"), which the runner
     * runs once and shares instead of running it in every case.
     */
    signInOnce?: boolean;
    /** Set when someone is watching: a token good only for this run's frames. */
    liveToken: string | null;
    /** Good only for this run's ask() prompts. Absent from older apps. */
    askToken?: string | null;
    /**
     * The project's shared helpers: code the runner puts before every
     * item's script, in the same test body. Absent from older apps.
     */
    helpers?: string | null;
  };
  environment: {
    name: string;
    webBaseUrl: string | null;
    apiBaseUrl: string | null;
    adminBaseUrl: string | null;
    /** Every variable, secrets included, decrypted for this run only. */
    vars: Record<string, string>;
    /**
     * Which of `vars` are secret. Their values are masked in everything the
     * runner sends back — page outlines record what was typed into fields.
     */
    secretKeys: string[];
  };
  items: {
    id: string;
    tcId: string;
    title: string;
    platform: Platform;
    /** Web items: the site whose base URL its pages open on. */
    site: WebSite;
    code: string;
  }[];
};

export type RunnerItemResult = {
  status: Exclude<RunItemStatus, "QUEUED">;
  durationMs?: number;
  error?: string;
  log?: string;
};

/** A project cases can be copied into. */
export type CopyTarget = { id: string; name: string };

/**
 * What copying into another project *would* do, computed without writing.
 * Counts reflect the chosen mode: skipped cases bring no requirement links.
 */
export type ProjectCopyPreview = {
  targetProjectName: string;
  cases: number;
  newCases: number;
  /** TC IDs the target already has — skipped or overwritten, per the mode. */
  existing: number;
  scripts: number;
  newModules: number;
  platformsAdded: Platform[];
  newEnvironments: number;
  /** Source environments the target already has by name — left as they are. */
  existingEnvironments: number;
  newRequirementDocs: number;
  newRequirements: number;
};

export type ProjectCopySummary = {
  targetProjectId: string;
  targetProjectName: string;
  created: number;
  updated: number;
  /** TC IDs left alone because the target already had them. */
  skipped: string[];
  scriptsCopied: number;
  modulesCreated: string[];
  platformsAdded: Platform[];
  environmentsCreated: string[];
  /** Secret variables copied without their value: fill them in the target. */
  secretsToFill: { environment: string; keys: string[] }[];
  requirementDocsCreated: number;
  requirementsCreated: number;
  requirementLinks: number;
};

/**
 * A prepared flow of automated cases — Web, Admin and API mixed — run one at
 * a time in its order. "Smoke test" is one.
 */
export interface ScenarioDto {
  id: string;
  name: string;
  /** The Web case whose script signs in once for the run. */
  signInTestCaseId: string | null;
  cases: ScenarioCaseDto[];
}

export interface ScenarioCaseDto {
  id: string;
  tcId: string;
  title: string;
  platform: Platform;
  module: string;
  /** Without a script, it is skipped when the scenario runs. */
  hasScript: boolean;
}

/** A running script waiting for a person to type a value in. */
export type RunPromptDto = {
  id: string;
  /** The case asking, e.g. "TC-LOGIN-0001". */
  label: string;
  question: string;
  askedAt: string;
  expiresAt: string;
};

/** An IA item on the storyboard, with the test cases of its requirement. */
export type StoryboardItemDto = {
  id: string;
  parentId: string | null;
  level: string;
  name: string;
  change: string;
  module: string | null;
  navigationPath: string;
  nextScreen: string;
  steps: string;
  rules: string;
  role: string;
  priority: string;
  questions: string;
  /** The requirement read from this row; null before it is read. */
  requirementId: string | null;
  testCases: { id: string; tcId: string; title: string; status: ExecutionStatus }[];
};

/** An IA document's screens and how the user moves between them. */
export type StoryboardDto = {
  docId: string;
  title: string;
  version: number;
  screens: { key: string; name: string; overlay: boolean; itemIds: string[] }[];
  edges: { from: string; to: string; kind: "nav" | "flow"; labels: string[] }[];
  items: StoryboardItemDto[];
  unplaced: string[];
};

/** One item of the project's IA: a row of the IA template. Empty text is "". */
export type IaItemDto = {
  /** Item ID: "1" for a module, "1.2" for its second feature, and so on. */
  code: string;
  parentCode: string | null;
  level: IaLevel;
} & Record<IaTextField, string>;

/** How an item differs from the version before. */
export type IaChangeDto = {
  code: string;
  kind: "ADDED" | "CHANGED" | "REMOVED";
  /** The item as it was: for CHANGED and REMOVED. */
  before: IaItemDto | null;
  /** The fields that differ, for CHANGED. */
  fields: (IaTextField | "level" | "parentCode")[];
};

/** A document an IA version was drafted from. */
export type IaSourceDto = {
  docId: string;
  title: string;
  version: number;
  /** That version was undone since: the document no longer says this. */
  undone?: boolean;
};

/** What undoing a document's latest version means for the IA. */
export type IaUndoEffectDto = {
  /** The IA as it stands was generated from that version. */
  usesIt: boolean;
  /** The IA version a proposal can go back to; null when there is none, or going back would lose other work. */
  goBackTo: number | null;
  /** Why it cannot: edited since, other documents went in too, or no IA before it. */
  reason: "EDITED" | "OTHER_DOCS" | "FIRST" | null;
  /** A proposal is waiting for review; "SAME" when it was drafted from that version. */
  waiting: "SAME" | "OTHER" | null;
};

export type IaVersionDto = {
  id: string;
  /** Numbered when applied; null for a proposal or a discarded one. */
  version: number | null;
  status: IaVersionStatus;
  origin: IaVersionOrigin;
  summary: string | null;
  sources: IaSourceDto[];
  createdAt: string;
  createdBy: { id: string; name: string };
  appliedAt: string | null;
  appliedBy: { id: string; name: string } | null;
  items: IaItemDto[];
  /** Against the version applied before it (for a proposal: the current one). */
  changes: IaChangeDto[];
};

/** A version in the history list, without its items. */
export type IaVersionSummaryDto = Omit<IaVersionDto, "items" | "changes"> & {
  itemCount: number;
  added: number;
  changed: number;
  removed: number;
};

/** The requirement an IA item became, and the test cases that verify it. */
export type IaCoverageDto = {
  code: string;
  requirementId: string;
  /** Its item was removed from the IA: the test cases are left to retire. */
  removed: boolean;
  testCases: {
    id: string;
    tcId: string;
    title: string;
    status: ExecutionStatus;
    platform: Platform;
    hasScript: boolean;
    /** Flagged after its requirement changed or was removed, until QA updates it or marks it still correct. */
    flagged: boolean;
  }[];
};

/** The IA tab: the current IA, a proposal waiting for review, and coverage. */
export type IaDto = {
  current: IaVersionDto | null;
  proposal: IaVersionDto | null;
  /** The IA document its versions are written to; null until the first is applied. */
  docId: string | null;
  coverage: IaCoverageDto[];
  /** Test cases on requirements the proposal changes or drops: flagged when it is applied. */
  affectedCases: number;
  /** Documents the IA was generated from whose version is another one since: a newer one, or the used one was undone. */
  outdatedSources: { docId: string; title: string; usedVersion: number; currentVersion: number; undone: boolean }[];
  /** The IA version from before an undone document version, when the IA can go back to it. */
  goBackTo: number | null;
};


/** Cases by latest result, for one node of the test case tree. */
export type CaseTreeCounts = Record<ExecutionStatus, number> & { total: number };

/**
 * The test case list's navigator: folders in order, each grouping modules;
 * modules in order, each with its folder (null: in none) and sub-modules.
 */
export type CaseTreeDto = {
  folders: (CaseTreeCounts & { id: string; name: string })[];
  modules: (CaseTreeCounts & {
    id: string;
    name: string;
    folderId: string | null;
    /** Null first (cases on the folder itself, shown as General), then named ones in natural order. */
    subModules: (CaseTreeCounts & { name: string | null })[];
  })[];
};

/** A module and sub-module, by name. */
export type CasePlace = { module: string; subModule: string | null };

/** What "Organize by IA" would change: cases and drafts moved to their IA module and feature. */
export type IaOrganizePlanDto = {
  /** False before the project's first IA version is applied. */
  hasIa: boolean;
  moves: { testCaseId: string; tcId: string; title: string; from: CasePlace; to: CasePlace }[];
  /** Drafts waiting for review that would move too. */
  drafts: number;
  /** Cases that verify no item of the current IA, and stay where they are. */
  unplaced: number;
  /** Modules the moves leave with no case at all (the Trash included): removed. */
  removedModules: string[];
  /** Modules put in their IA module's folder (folders are made as needed). */
  regrouped: { module: string; folder: string }[];
};

export type IaOrganizeResult = { moved: number; drafts: number; removedModules: string[]; regrouped: number };

/** A test case made before the IA, and the IA item the AI found it verifies. */
export type IaLinkMatchDto = {
  testCaseId: string;
  tcId: string;
  title: string;
  /** Where the case is listed now: "Module › Sub-module". */
  place: string;
  /** The IA item's requirement, which the link would be to. */
  requirementId: string;
  code: string;
  /** "1.2.3 OTP expiry", with the module and feature above it. */
  item: string;
  path: string | null;
  /** Why the AI matched them, in one line. */
  reason: string;
};

/**
 * "Link to IA": the cases that verify no IA item yet, the latest matching
 * job, and its matches still to review — those whose case is still unlinked
 * and whose item is still in the IA.
 */
export type IaLinkStateDto = {
  hasIa: boolean;
  unlinked: number;
  job: AiJobDto | null;
  matches: IaLinkMatchDto[];
  /** Cases the job looked at and found no IA item for, still unlinked. */
  unmatched: { testCaseId: string; tcId: string; title: string }[];
};

export type IaLinkResult = { linked: number };

/** What the AI suggests for one case: its label, and whether it is a key case. */
export type KeyCaseSuggestionDto = {
  testCaseId: string;
  tcId: string;
  title: string;
  /** "Folder › Module". */
  place: string;
  /** Null when the case is labelled already: that label stands. */
  polarity: CasePolarity | null;
  /** The label it has or would get. */
  shownPolarity: CasePolarity | null;
  key: boolean;
  /** Why it is a key case, in one line; empty when it is not. */
  reason: string;
};

/** "Suggest key cases": where the project stands, and the latest job's suggestions still to review. */
export type KeyCaseStateDto = {
  total: number;
  keyCount: number;
  unlabelled: number;
  job: AiJobDto | null;
  suggestions: KeyCaseSuggestionDto[];
};

export type KeyCaseSaveResult = { key: number; labelled: number };

/** A case "Rename to IA codes" would give its IA item's TC ID. */
export type IaRenameDto = {
  testCaseId: string;
  from: string;
  to: string;
  /** The IA item it is named after: "1.1.1 Code entry and Verify". */
  item: string;
  code: string;
};

/**
 * What "Rename to IA codes" would do: each case verifying an IA item, whose
 * TC ID is not yet made from that item's code, and the ID it would get.
 */
export type IaRenamePlanDto = { hasIa: boolean; renames: IaRenameDto[] };

export type IaRenameResult = { renamed: number };

/** A browser sign-in to Claude under way: the link to open, and the attempt to finish. */
export type ClaudeSignInStart = { id: string; url: string; expiresInSeconds: number };
