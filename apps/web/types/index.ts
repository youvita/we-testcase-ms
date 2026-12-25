import type { Role, TestCaseSource } from "@wetestcase/dto";
import type {
  Attachment,
  Comment,
  ExecutionStatus,
  FixStatus,
  FixStatusEvent,
  Module,
  Platform,
  Project,
  Priority,
  ProjectStatus,
  TestCase,
  TestExecution,
  TestType,
  User,
} from "@prisma/client";

// Framework-free DTOs — re-exported so existing `@/types` imports keep working.
export type {
  StatusBreakdown,
  ModuleProgress,
  DailyExecutionPoint,
  Paginated,
  ImportRowError,
  ImportSummary,
  ImportPreview,
  StatusFilterValue,
  TestTypeFilterValue,
  PriorityFilterValue,
  ProjectStatusFilterValue,
} from "@wetestcase/dto";

export type {
  Attachment,
  Comment,
  ExecutionStatus,
  FixStatus,
  FixStatusEvent,
  Module,
  Platform,
  Priority,
  Project,
  ProjectStatus,
  TestCase,
  TestExecution,
  TestType,
};

/**
 * Public shape of a user — never includes auth material.
 *
 * `role` is narrowed to the Role union here rather than left as the database's
 * String, so UI components can use it directly. Services are responsible for
 * passing rows through `toRole` on the way out.
 */
export type PublicUser = Omit<
  Pick<
    User,
    "id" | "name" | "email" | "image" | "role" | "isActive" | "pendingApproval" | "declinedAt" | "createdAt"
  >,
  "role"
> & {
  role: Role;
  /** As the person typed it; sign-in ignores case. */
  username: string | null;
};

/** A person on a project — product owner or one of the people in charge. */
export type ProjectPerson = Pick<User, "id" | "name" | "email" | "image">;

/** A run environment, as the project form and labels need it. */
export type ProjectEnvironmentOption = { id: string; name: string };

export type ProjectWithStats = Project & {
  productOwner: ProjectPerson | null;
  /** People in charge, flattened out of the join table by the service. */
  members: ProjectPerson[];
  defaultEnvironment: ProjectEnvironmentOption | null;
  /** The run environments it could default to. */
  runEnvironments: ProjectEnvironmentOption[];
  moduleCount: number;
  /** Its scenarios, each with how many automated cases a run of it would run. */
  scenarios: { id: string; name: string; caseCount: number }[];
  stats: import("@wetestcase/dto").StatusBreakdown;
};

export type DashboardSummary = {
  totalProjects: number;
  activeProjects: number;
  stats: import("@wetestcase/dto").StatusBreakdown;
  moduleProgress: import("@wetestcase/dto").ModuleProgress[];
  daily: import("@wetestcase/dto").DailyExecutionPoint[];
};

export type ExecutionWithDetails = TestExecution & {
  tester: Pick<User, "id" | "name" | "email" | "image">;
  attachments: Attachment[];
  /** Present when an automated run recorded this result. */
  runItem?: { id: string; run: { id: string; number: number | null; code: string | null } } | null;
};

/** A module's sub-module, as its cases name it. */
export type SubModuleOption = { moduleId: string; name: string; count: number };

export type TestCaseListItem = Pick<
  TestCase,
  | "id"
  | "tcId"
  | "title"
  | "testType"
  | "priority"
  | "polarity"
  | "isKey"
  | "platform"
  | "site"
  | "status"
  | "fixStatus"
  | "lastExecutedAt"
  | "updatedAt"
  | "createdAt"
  | "moduleId"
  | "subModule"
  | "signedOffAt"
> & {
  module: Pick<Module, "id" | "name">;
  /** Who wrote it; null when made before that was recorded or the user is gone. */
  createdBy: { id: string; name: string } | null;
  /** Present when the case has an automation script. */
  script: { updatedAt: Date } | null;
  /** No script saved yet, but the AI has started one. */
  aiScriptStarted: boolean;
  /** How it was made; "earlier" when made before that was recorded. */
  source: TestCaseSource;
  /** A requirement it verifies changed since; it may need updating. */
  requirementChanged: boolean;
  /** Its latest result is the client's, from an imported UAT checklist. */
  clientResult: { tester: string; remarks: string | null; testedOn: string | null } | null;
};

/**
 * A discussion post. `author.role` is left as the database String rather than
 * narrowed to Role — it is only used to label who is speaking.
 */
export type CommentWithAuthor = Comment & {
  author: Pick<User, "id" | "name" | "email" | "image" | "role">;
  /** Set on a withdrawn comment; `body` is blanked out when it is. */
  deletedBy: Pick<User, "id" | "name"> | null;
  /** A question's addressee, when it went to one PO rather than all. */
  questionTo?: Pick<User, "id" | "name"> | null;
  /** Who put a question's answer into the case, or said it needed no change. */
  settledBy?: Pick<User, "id" | "name"> | null;
  /** Files posted with it; none on a withdrawn one. */
  attachments?: Attachment[];
};

/** A logged developer triage change, with who made it. */
export type FixStatusEventWithActor = FixStatusEvent & {
  actor: Pick<User, "id" | "name">;
};

export type { FixStatusEvent as FixStatusEventRow };

export type TestCaseWithDetails = TestCase & {
  module: Pick<Module, "id" | "name">;
  /** Who signed it off for PMs; null while waiting, or for a case signed off before sign-off was recorded. */
  signedOffBy: Pick<User, "id" | "name"> | null;
  /** Who made it; null for a case made before that was recorded. */
  createdBy: Pick<User, "id" | "name"> | null;
  project: Pick<Project, "id" | "name" | "version" | "environment">;
  executions: ExecutionWithDetails[];
  fixStatusBy: Pick<User, "id" | "name"> | null;
  fixStatusEvents: FixStatusEventWithActor[];
  /** Traceability: the requirements this case verifies. */
  requirements: {
    /** Its text changed after the case was linked; null once seen to. */
    requirementChangedAt: Date | null;
    requirement: {
      id: string;
      code: string;
      title: string;
      openQuestions: string | null;
      doc: { title: string; version: number };
      /** REMOVED: gone from its document or the IA; the flag asks to retire the case. */
      status: "ACTIVE" | "REMOVED";
    };
  }[];
};

/** Importing a UAT checklist the client returned — see client-results.service.ts. */
export type ClientResultsPreview = {
  /** The checklist's document number, from its Cover sheet. */
  checklistNo: string | null;
  /** The environment the client tested on, when it is one of the project's. */
  environmentName: string | null;
  /** Rows with a result, matched to a case: what importing would record. */
  results: { passed: number; failed: number; blocked: number };
  /** Who tested, as written in "Tested By". */
  testers: string[];
  /** Rows the client left without a result: not tested, nothing recorded. */
  blank: number;
  /** Rows that cannot be recorded, and why. */
  problems: { row: number; tcId: string; reason: string }[];
};

export type ClientResultsSummary = ClientResultsPreview & { recorded: number };
