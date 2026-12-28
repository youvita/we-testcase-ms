import { z } from "zod";

import {
  AI_JOB_KINDS,
  AI_JOB_OUTCOMES,
  AI_MODELS,
  CLOSING_FIX_STATUSES,
  EXECUTION_STATUSES,
  FIX_STATUSES,
  GENERATION_DEPTHS,
  IA_LEVELS,
  PLATFORMS,
  WEB_SITES,
  CASE_POLARITIES,
  PRIORITIES,
  PROJECT_STATUSES,
  REQUIREMENT_DOC_KINDS,
  ROLE_VALUES,
  RUN_SCOPES,
  RUN_SPEEDS,
  TEST_CASE_SOURCES,
  TEST_TYPES,
} from "./enums";

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export const roleSchema = z.enum(
  ROLE_VALUES as [string, ...string[]],
) as z.ZodEnum<["ADMIN", "PO", "QA", "DEVELOPER"]>;

export const executionStatusSchema = z.enum(EXECUTION_STATUSES);
export const testTypeSchema = z.enum(TEST_TYPES);
export const prioritySchema = z.enum(PRIORITIES);
export const platformSchema = z.enum(PLATFORMS);
export const webSiteSchema = z.enum(WEB_SITES);
export const projectStatusSchema = z.enum(PROJECT_STATUSES);

const trimmed = (max: number) => z.string().trim().max(max);
/**
 * Optional free text. Accepts absent, `null` or `""` and yields undefined, so
 * the schema also accepts what it produces — clients that validate with it and
 * post the parsed result must not be rejected for an untouched field.
 */
const optionalText = (max: number) =>
  trimmed(max)
    .nullish()
    .transform((v) => (v == null || v === "" ? undefined : v));

/** Accepts "" / undefined / "YYYY-MM-DD" / ISO string and yields Date | null. */
const optionalDate = z
  .union([z.string(), z.date(), z.null()])
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === null || value === "") return null;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid date" });
      return z.NEVER;
    }
    return date;
  });

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * A username: what Better Auth's username plugin accepts (3–30 letters,
 * numbers, dots and underscores). It is stored lowercase, so "Vita" and
 * "vita" are the same name.
 */
export const usernameSchema = z
  .string()
  .trim()
  .min(3, "Username must be at least 3 characters")
  .max(30, "Username must be at most 30 characters")
  .regex(/^[a-zA-Z0-9_.]+$/, "Use only letters, numbers, dots and underscores");

/** Sign in with either: anything with an @ is taken as the email. */
export const loginSchema = z.object({
  login: z.string().trim().min(1, "Enter your email or username"),
  password: z.string().min(1, "Password is required"),
});

export function isEmailLogin(login: string): boolean {
  return login.includes("@");
}

export const registerSchema = z
  .object({
    name: trimmed(120).min(2, "Name must be at least 2 characters"),
    username: usernameSchema,
    email: z.string().trim().email("Enter a valid email address"),
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string().min(1, "Confirm your password"),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;

export const profileSchema = z.object({
  name: trimmed(120).min(2, "Name must be at least 2 characters"),
  username: usernameSchema,
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string().min(1, "Confirm your new password"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "New password must be different from the current one",
    path: ["newPassword"],
  });

export type ProfileInput = z.infer<typeof profileSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

// ---------------------------------------------------------------------------
// Project
// ---------------------------------------------------------------------------

/**
 * A project's editable fields.
 *
 * Every optional field here accepts its own *output* as input (`null` as well as
 * `""`/absent). That matters because the client validates with this schema too,
 * and react-hook-form submits the parsed result — so "no environment" reaches the
 * API as `null`, not as the `"none"` the Select used. A schema that rejected
 * that would fail only for users who left the field alone.
 */
export const projectSchema = z
  .object({
    name: trimmed(160).min(2, "Project name must be at least 2 characters"),
    description: optionalText(2000),
    version: optionalText(60),
    /** Named on the UAT checklist's Cover and sign-off table. */
    clientName: optionalText(160),
    serviceProvider: optionalText(160),
    /**
     * One of the project's run environments, or null for none. Absent leaves
     * it as it is (as with memberIds) — a new project has none to choose yet.
     */
    defaultEnvironmentId: z
      .string()
      .nullish()
      .transform((v) => (v === "" || v === "none" ? null : v)),
    status: projectStatusSchema.default("PLANNING"),
    /** The product owner (a PO or an admin): required — new comments on cases go to them. */
    productOwnerId: z
      .string({ required_error: "Choose the product owner", invalid_type_error: "Choose the product owner" })
      .trim()
      .refine((v) => v !== "" && v !== "none", "Choose the product owner"),
    /**
     * Everyone in charge — QA, developers — alongside the product owner. Order is not significant.
     *
     * Absent is *not* the same as empty: an update that omits this leaves the
     * existing people in place, while `[]` clears them. Without that
     * distinction any client that did not know about the field — an old tab
     * still running yesterday's bundle, a script that only renames a project —
     * would silently revoke everyone's access on save.
     */
    memberIds: z
      .array(z.string().min(1))
      .nullish()
      .transform((v) => (v == null ? undefined : Array.from(new Set(v)))),
    /**
     * Platforms the project is tested on. Absent leaves them as they are (as
     * with memberIds); present must name at least one. Stored in PLATFORMS
     * order so every list of them reads the same way.
     */
    platforms: z
      .array(platformSchema)
      .min(1, "Select at least one platform")
      .nullish()
      .transform((v) =>
        v == null ? undefined : PLATFORMS.filter((p) => v.includes(p)),
      ),
    startDate: optionalDate,
    endDate: optionalDate,
  })
  .refine(
    (data) =>
      !data.startDate || !data.endDate || data.endDate >= data.startDate,
    { message: "End date must be on or after the start date", path: ["endDate"] },
  );

export const projectUpdateSchema = projectSchema;

export type ProjectInput = z.input<typeof projectSchema>;
export type ProjectOutput = z.output<typeof projectSchema>;

// ---------------------------------------------------------------------------
// Module
// ---------------------------------------------------------------------------

export const moduleSchema = z.object({
  name: trimmed(120).min(1, "Module name is required"),
  description: optionalText(1000),
  position: z.coerce.number().int().min(0).default(0),
});

export type ModuleInput = z.input<typeof moduleSchema>;

// ---------------------------------------------------------------------------
// Test case
// ---------------------------------------------------------------------------

export const testCaseSchema = z.object({
  moduleId: z.string().min(1, "Select a module"),
  /** A group inside the module, e.g. "Create" under Customers. */
  subModule: optionalText(120),
  tcId: trimmed(60).min(1, "TC ID is required"),
  title: trimmed(500).min(3, "Test case title must be at least 3 characters"),
  preconditions: optionalText(4000),
  steps: optionalText(8000),
  expectedResult: optionalText(4000),
  /** What the PO still has to confirm, kept out of the expected result. */
  openQuestions: optionalText(4000),
  testType: testTypeSchema.default("FUNCTIONAL"),
  priority: prioritySchema.default("MEDIUM"),
  // Omitted means the project's first platform — not Web, which the
  // project may not have.
  platform: platformSchema.optional(),
  /** Web cases: the Web or Admin site. Omitted keeps it (Web when new). */
  site: webSiteSchema.optional(),
  /** Positive or negative; null for not labelled. Omitted keeps it. */
  polarity: z.enum(CASE_POLARITIES).nullable().optional(),
});

export type TestCaseInput = z.input<typeof testCaseSchema>;

/**
 * QA deals with a PO's answer on a case: `update` puts it into the case's
 * text; without it, the answer needed no change.
 */
/** A case's text as a PO's answer changes it: every field, empty to clear. */
export const caseTextSchema = z.object({
  preconditions: optionalText(4000),
  steps: optionalText(8000),
  expectedResult: optionalText(4000),
  openQuestions: optionalText(4000),
});

export type CaseTextInput = z.infer<typeof caseTextSchema>;

/** A case's open questions, edited on their own. */
export const caseOpenQuestionsSchema = z.object({ openQuestions: optionalText(4000) });

export const settleAnswerSchema = z.object({
  update: caseTextSchema.optional(),
});

export type SettleAnswerInput = z.infer<typeof settleAnswerSchema>;

/**
 * Ask the AI how a case should change after the PO answered: a question in
 * the case's discussion (`comment`), or one on a requirement it verifies.
 */
export const suggestCaseUpdateSchema = z.object({
  source: z.object({
    kind: z.enum(["comment", "requirement"]),
    questionId: z.string().min(1),
  }),
  model: z.enum(AI_MODELS).optional(),
});

export type SuggestCaseUpdateInput = z.infer<typeof suggestCaseUpdateSchema>;

/** Check which of the project's test cases a document changes. */
export const impactCheckSchema = z.object({
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
});
export type ImpactCheckInput = z.input<typeof impactCheckSchema>;

/** Match a document's points with the test cases that check them. */
export const coverageCheckSchema = z.object({
  /** Judge everything anew, instead of keeping the answers for what did not change. */
  fresh: z.boolean().optional(),
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
});
export type CoverageCheckInput = z.input<typeof coverageCheckSchema>;

/** A person's own answer for one point of a coverage check, over the AI's. */
export const coverageDecisionSchema = z.discriminatedUnion("action", [
  /** This test case checks it. */
  z.object({ action: z.literal("link"), jobId: z.string().min(1), pointId: z.string().min(1), testCaseId: z.string().min(1) }),
  /** It needs no test case. */
  z.object({ action: z.literal("not_needed"), jobId: z.string().min(1), pointId: z.string().min(1) }),
  /** QA has to test it, though the AI says only a developer can. */
  z.object({ action: z.literal("needs_test"), jobId: z.string().min(1), pointId: z.string().min(1) }),
  /** Back to the AI's answer. */
  z.object({ action: z.literal("undo"), jobId: z.string().min(1), pointId: z.string().min(1) }),
]);
export type CoverageDecisionInput = z.input<typeof coverageDecisionSchema>;

/** Accept or skip an impact check's suggestions; `text` is QA's own wording of one update. */
export const impactDecisionSchema = z
  .object({
    jobId: z.string().min(1),
    itemIds: z.array(z.string().min(1)).min(1, "Pick at least one suggestion").max(2000),
    action: z.enum(["accept", "skip"]),
    text: z
      .object({
        title: trimmed(500).min(3, "Give the test case a title"),
        preconditions: z.string().max(20_000),
        steps: z.string().max(20_000),
        expectedResult: z.string().max(20_000),
      })
      .optional(),
  })
  .refine((input) => !input.text || (input.itemIds.length === 1 && input.action === "accept"), {
    message: "Edit one suggestion at a time",
  });
export type ImpactDecisionInput = z.input<typeof impactDecisionSchema>;

/** Restore from, or delete forever out of, the Trash. No ids: the whole Trash. */
export const trashActionSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500).optional(),
});

export const testCaseBulkDeleteSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1, "Select at least one test case")
    .max(200, "Delete at most 200 test cases at a time"),
});

/** Put the selected cases in one sub-module, or none ("" clears it). */
export const testCaseBulkSubModuleSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1, "Select at least one test case")
    .max(200, "Change at most 200 test cases at a time"),
  subModule: optionalText(120),
});

export type TestCaseBulkSubModuleInput = z.input<typeof testCaseBulkSubModuleSchema>;

/**
 * Bulk move to a module — one of the project's, or a new one by name — and
 * into a sub-module there, or none.
 */
export const testCaseMoveSchema = z
  .object({
    ids: z
      .array(z.string().min(1))
      .min(1, "Select at least one test case")
      .max(200, "Move at most 200 test cases at a time"),
    moduleId: z.string().min(1).optional(),
    newModule: optionalText(120),
    subModule: optionalText(120),
  })
  .refine((input) => Boolean(input.moduleId) !== Boolean(input.newModule), {
    message: "Choose a module, or name a new one",
    path: ["moduleId"],
  });

export type TestCaseMoveInput = z.input<typeof testCaseMoveSchema>;

/** Move every case of a module into another, then remove the emptied one. */
export const moduleMergeSchema = z.object({
  targetModuleId: z.string().min(1, "Choose the module to merge into"),
});

export type ModuleMergeInput = z.input<typeof moduleMergeSchema>;

/** A module's new name; nothing else about it changes. */
export const moduleRenameSchema = z.object({
  name: trimmed(120).min(1, "Module name is required"),
});

/** A folder in the test case list: only groups modules. */
export const moduleFolderSchema = z.object({
  name: trimmed(120).min(1, "Folder name is required"),
});
export type ModuleFolderInput = z.input<typeof moduleFolderSchema>;

/** Puts a module in a folder; null takes it out of any. */
export const moduleFolderAssignSchema = z.object({
  folderId: z.string().min(1).nullable(),
});
export type ModuleFolderAssignInput = z.input<typeof moduleFolderAssignSchema>;

/** Move a folder among the project's other folders: 0 puts it first. */
export const moduleFolderMoveSchema = z.object({
  position: z.number().int().min(0).max(10_000),
});

/** Find the IA item each case made before the IA verifies. */
export const iaLinkFindSchema = z.object({
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
});
export type IaLinkFindInput = z.input<typeof iaLinkFindSchema>;

/** Link these cases to these IA requirements: only adds links, changes nothing else. */
export const iaLinkSaveSchema = z.object({
  links: z
    .array(z.object({ testCaseId: z.string().min(1), requirementId: z.string().min(1) }))
    .min(1, "Pick at least one match")
    .max(5000),
});
export type IaLinkSaveInput = z.input<typeof iaLinkSaveSchema>;

/** Label cases positive or negative (null clears it), or make them key or not. */
export const caseLabelsSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(5000),
    polarity: z.enum(CASE_POLARITIES).nullable().optional(),
    isKey: z.boolean().optional(),
  })
  .refine((value) => value.polarity !== undefined || value.isKey !== undefined, "Nothing to change");
export type CaseLabelsInput = z.input<typeof caseLabelsSchema>;

/** Start the AI suggesting key cases. */
export const keyCaseSuggestSchema = z.object({
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
});
export type KeyCaseSuggestInput = z.input<typeof keyCaseSuggestSchema>;

/** Save the suggestions QA kept, as reviewed; the rest of that job's are dropped. */
export const keyCaseSaveSchema = z.object({
  jobId: z.string().min(1),
  keyIds: z.array(z.string().min(1)).max(5000),
  positiveIds: z.array(z.string().min(1)).max(5000),
  negativeIds: z.array(z.string().min(1)).max(5000),
});
export type KeyCaseSaveInput = z.input<typeof keyCaseSaveSchema>;

/** Rename these cases to their IA codes; all of them when none are named. */
export const iaRenameSchema = z.object({
  testCaseIds: z.array(z.string().min(1)).max(5000).optional(),
});
export type IaRenameInput = z.input<typeof iaRenameSchema>;

/**
 * Rename one of a module's sub-modules on every case in it, or (no `to`)
 * take its cases out of any sub-module.
 */
export const subModuleRenameSchema = z.object({
  moduleId: z.string().min(1),
  from: trimmed(120).min(1),
  to: optionalText(120),
});

export type SubModuleRenameInput = z.input<typeof subModuleRenameSchema>;

/**
 * Copy cases, with their scripts, into another project.
 *
 * The scope is the ticked rows, one module, or the whole project. `mode`
 * decides what happens to a TC ID the target already has, as on import.
 */
export const projectCopySchema = z.object({
  targetProjectId: z.string().min(1, "Choose a project to copy to"),
  scope: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("cases"),
      ids: z
        .array(z.string().min(1))
        .min(1, "Select at least one test case")
        .max(200, "Copy at most 200 selected test cases at a time"),
    }),
    z.object({ kind: z.literal("module"), moduleId: z.string().min(1) }),
    z.object({ kind: z.literal("project") }),
  ]),
  mode: z.enum(["skip", "overwrite"]).default("skip"),
  includeEnvironments: z.boolean().default(true),
  includeRequirements: z.boolean().default(true),
});

export type ProjectCopyInput = z.input<typeof projectCopySchema>;
export type ProjectCopyRequest = z.output<typeof projectCopySchema>;

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

export const executionSchema = z.object({
  status: executionStatusSchema,
  actualResult: optionalText(4000),
  comment: optionalText(2000),
  /** The run environment it was tested on, by name; blank if not said. */
  environmentName: optionalText(60),
});

export type ExecutionInput = z.input<typeof executionSchema>;

/**
 * A correction to an already-recorded result.
 * `executedAt` and the tester are not editable.
 */
export const executionEditSchema = z.object({
  status: executionStatusSchema,
  actualResult: optionalText(4000),
  comment: optionalText(2000),
});

export type ExecutionEditInput = z.input<typeof executionEditSchema>;

// ---------------------------------------------------------------------------
// Discussion & developer triage
// ---------------------------------------------------------------------------

/** Post to a case's discussion: a comment, or a reply under one. */
export const commentSchema = z.object({
  body: trimmed(4000).min(1, "Write something before posting"),
  replyToId: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
  /**
   * A question for the PO rather than a comment: the PO's reply to it is an
   * answer, which asks to be put into the case. Only a new post, not a reply.
   */
  question: z.boolean().optional(),
});

export type CommentInput = z.infer<typeof commentSchema>;

/** Its author changing a post's text. Empty only on a post with files. */
export const commentEditSchema = z.object({ body: trimmed(4000) });
export type CommentEditInput = z.infer<typeof commentEditSchema>;

/** A post sent with files: then the text may be left empty. */
export const commentWithFilesSchema = commentSchema.extend({ body: trimmed(4000) });

/** Ask the PO about a case: one of them, or every PO when `toUserId` is empty. */
export const questionSchema = z.object({
  body: trimmed(4000).min(1, "Write the question first"),
  toUserId: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
});

export type QuestionInput = z.input<typeof questionSchema>;

/** Ask the PO about a requirement or a review draft — exactly one of them. */
export const poQuestionSchema = questionSchema
  .extend({
    requirementId: z.string().min(1).optional(),
    draftId: z.string().min(1).optional(),
  })
  .refine((input) => Boolean(input.requirementId) !== Boolean(input.draftId), {
    message: "Ask about one requirement or one draft",
  });

export type PoQuestionInput = z.input<typeof poQuestionSchema>;

/** Settle a question for the PO, or open it again. */
export const poQuestionResolveSchema = z.object({
  resolved: z.boolean(),
  /**
   * On resolving: open questions it settled, to take off its requirement's
   * (or draft's) list — they no longer wait on the PO.
   */
  removeOpenQuestions: z.array(z.string().trim().min(1).max(2000)).max(50).optional(),
});

/** Mark notifications read: these ids, or every one when `ids` is absent. */
export const notificationsReadSchema = z.object({
  ids: z.array(z.string().min(1)).max(200).optional(),
});

export const fixStatusSchema = z
  .object({
    fixStatus: z.enum(["NONE", ...FIX_STATUSES]),
    note: optionalText(1000),
  })
  .refine(
    (input) =>
      !CLOSING_FIX_STATUSES.includes(
        input.fixStatus as (typeof CLOSING_FIX_STATUSES)[number],
      ) || Boolean(input.note?.trim()),
    { message: "Give a reason for closing this", path: ["note"] },
  );

export type FixStatusInput = z.infer<typeof fixStatusSchema>;

// ---------------------------------------------------------------------------
// Users (admin)
// ---------------------------------------------------------------------------

export const userCreateSchema = z.object({
  name: trimmed(120).min(2, "Name must be at least 2 characters"),
  username: usernameSchema,
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  role: roleSchema,
});

export const userUpdateSchema = z.object({
  name: trimmed(120).min(2, "Name must be at least 2 characters").optional(),
  username: usernameSchema.optional(),
  role: roleSchema.optional(),
  isActive: z.boolean().optional(),
});

/** An Admin setting a new password for someone who has forgotten theirs. */
export const userPasswordResetSchema = z.object({
  password: z.string().min(8, "Password must be at least 8 characters"),
});

export type UserCreateInput = z.infer<typeof userCreateSchema>;
export type UserUpdateInput = z.infer<typeof userUpdateSchema>;
export type UserPasswordResetInput = z.infer<typeof userPasswordResetSchema>;

// ---------------------------------------------------------------------------
// Requirements & AI
// ---------------------------------------------------------------------------

export const claudeConnectSchema = z.object({
  token: z.string().trim().min(20, "Paste the token from `claude setup-token`"),
});

/** Finishing a browser sign-in: the attempt, and the code Claude showed at the end. */
export const claudeSignInFinishSchema = z.object({
  id: z.string().trim().min(1).max(100),
  code: z.string().trim().min(1, "Paste the code Claude showed you").max(1000),
});

export const requirementDocKindSchema = z.enum(REQUIREMENT_DOC_KINDS);

/** A document given as pasted text. Uploads carry the same fields as form data. */
/** A feature's folder; blank means none. */
const docFolder = trimmed(80)
  .nullish()
  .transform((value) => value || null);

export const requirementDocTextSchema = z.object({
  title: trimmed(200).min(2, "Give the document a title"),
  /** Absent: detected from the title, file name and text. */
  kind: requirementDocKindSchema.optional(),
  folder: docFolder,
  content: z
    .string()
    .trim()
    .min(50, "Paste at least a paragraph of the document")
    .max(600_000, "The document is too long — split it into parts"),
});

export type RequirementDocTextInput = z.input<typeof requirementDocTextSchema>;

/** The PO confirming requirements — or taking that back. */
export const requirementVerifySchema = z.object({
  ids: z.array(z.string().min(1)).min(1, "Select at least one requirement").max(2000),
  verified: z.boolean().default(true),
});

export type RequirementVerifyInput = z.infer<typeof requirementVerifySchema>;

/** Move a document to another folder, or out of any. */
export const requirementDocUpdateSchema = z.object({ folder: docFolder });

export const requirementDocFolderSchema = docFolder;

/** Rename a feature folder: every document in it moves to the new name. */
export const requirementDocFolderRenameSchema = z.object({
  from: trimmed(80).min(1, "Which folder?"),
  to: trimmed(80).min(1, "Give the folder a name"),
});

export type RequirementDocFolderRenameInput = z.infer<typeof requirementDocFolderRenameSchema>;

/** A new version of an existing document, pasted as text. */
export const requirementDocVersionTextSchema = requirementDocTextSchema.pick({ content: true });

/**
 * QA settling what a new version did to a requirement: keep one the reading
 * did not find, confirm it removed, or say whether a possible match is the
 * same requirement under a new code.
 */
export const requirementReviewSchema = z.object({
  action: z.enum(["keep", "remove", "restore", "merge", "notSame"]),
});

export type RequirementReviewInput = z.infer<typeof requirementReviewSchema>;

export const requirementSchema = z.object({
  code: trimmed(60).min(1, "Code is required"),
  title: trimmed(500).min(3, "Title must be at least 3 characters"),
  description: optionalText(8000),
  acceptanceCriteria: optionalText(8000),
  openQuestions: optionalText(4000),
  section: optionalText(200),
});

export type RequirementInput = z.input<typeof requirementSchema>;

/** A requirement added by hand needs to say which document it belongs to. */
export const requirementCreateSchema = requirementSchema.extend({
  docId: z.string().min(1, "Select a document"),
});

/** How many requirements one drafting run takes. */
export const MAX_DRAFT_REQUIREMENTS = 200;

export const generateTestCasesSchema = z.object({
  requirementIds: z
    .array(z.string().min(1))
    .min(1, "Select at least one requirement")
    .max(MAX_DRAFT_REQUIREMENTS, `Generate for at most ${MAX_DRAFT_REQUIREMENTS} requirements at a time`),
  // Omitted means the project's first platform — not Web, which the
  // project may not have.
  platform: platformSchema.optional(),
  depth: z.enum(GENERATION_DEPTHS).default("essential"),
  /** Extra guidance for this run, e.g. "focus on validation messages". */
  instructions: optionalText(2000),
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
});

export type GenerateTestCasesInput = z.input<typeof generateTestCasesSchema>;

export const testCaseDraftSchema = z.object({
  moduleName: trimmed(120).min(1, "Module is required"),
  subModule: optionalText(120),
  title: trimmed(500).min(3, "Title must be at least 3 characters"),
  preconditions: optionalText(4000),
  steps: optionalText(8000),
  expectedResult: optionalText(4000),
  /** What the PO still has to confirm, kept out of the expected result. */
  openQuestions: optionalText(4000),
  testType: testTypeSchema.default("FUNCTIONAL"),
  /** Left out: a new draft has no label, and an edited one keeps its own. */
  polarity: z.enum(CASE_POLARITIES).nullable().optional(),
  priority: prioritySchema.default("MEDIUM"),
  // Omitted means the project's first platform — not Web, which the
  // project may not have.
  platform: platformSchema.optional(),
  /** "LOGIN" for TC-LOGIN-01; blank for the default. */
  tcIdPrefix: z.string().max(60).nullish(),
});

export type TestCaseDraftInput = z.input<typeof testCaseDraftSchema>;

/** A draft Ask AI writes: it waits in Review drafts like the AI's other drafts. */
export const newTestCaseDraftSchema = testCaseDraftSchema.extend({
  /** The requirements it verifies; on accept it is linked to them. */
  requirementIds: z.array(z.string().min(1)).max(20).default([]),
});

export type NewTestCaseDraftInput = z.input<typeof newTestCaseDraftSchema>;

/** One TC ID prefix for several drafts — a module's, say. Blank: the default. */
export const draftPrefixSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  tcIdPrefix: z.string().max(60).nullish(),
});

/** One module for several drafts: renaming a module's group before accepting. */
export const draftModuleSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  moduleName: trimmed(120).min(1, "Module is required"),
});

export const draftReviewSchema = z.object({
  action: z.enum(["accept", "reject"]),
  ids: z
    .array(z.string().min(1))
    .min(1, "Select at least one draft")
    .max(200, "Review at most 200 drafts at a time"),
});

export type DraftReviewInput = z.infer<typeof draftReviewSchema>;

// ---------------------------------------------------------------------------
// Automation
// ---------------------------------------------------------------------------

/**
 * A path after the base URL, e.g. "/kh/login". Blank is undefined: callers
 * fall back to the environment's start page, then "/".
 */
const startPathSchema = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .transform((v) => (v ? (v.startsWith("/") ? v : `/${v}`) : undefined));

/** "Watch live" and its speed, shared by every way of starting a run. */
const liveViewFields = {
  liveView: z.boolean().default(false),
  speed: z
    .enum(Object.keys(RUN_SPEEDS) as [keyof typeof RUN_SPEEDS, ...(keyof typeof RUN_SPEEDS)[]])
    .default("normal"),
};

/** http(s) only: these are pasted into a browser and an HTTP client. */
const baseUrl = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .transform((v) => (v ? v.replace(/\/+$/, "") : undefined))
  .refine((v) => !v || /^https?:\/\/[^\s]+$/i.test(v), {
    message: "Use a full http:// or https:// URL",
  });

export const runVariableSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[A-Z_][A-Z0-9_]*$/, "Use UPPER_SNAKE_CASE, e.g. USER_EMAIL")
    .max(60),
  /**
   * Null on a secret means "keep the stored value" — the browser never has it
   * to send back.
   */
  value: z.string().max(4000).nullable(),
  secret: z.boolean().default(false),
  /** Which site it is for, to show it there; scripts read it the same way. */
  group: z.enum(["WEB", "ADMIN", "API"]).nullish().transform((v) => v ?? null),
});

export const runEnvironmentSchema = z
  .object({
    name: trimmed(60).min(1, "Name is required"),
    webBaseUrl: baseUrl,
    apiBaseUrl: baseUrl,
    adminBaseUrl: baseUrl,
    startPath: startPathSchema,
    adminStartPath: startPathSchema,
    variables: z.array(runVariableSchema).max(100).default([]),
  })
  .refine(
    (env) =>
      new Set(env.variables.map((v) => v.key)).size === env.variables.length,
    { message: "Each variable name can be used once", path: ["variables"] },
  );

export type RunEnvironmentInput = z.input<typeof runEnvironmentSchema>;
export type RunEnvironmentOutput = z.output<typeof runEnvironmentSchema>;

/** What an environments backup file says it is, so another JSON file is refused. */
export const RUN_ENVIRONMENT_FILE_TYPE = "wetestcase-environments";

/**
 * A project's environments as a file, to add to a project later. A secret's
 * value is null in it; one typed into the file is taken. `secrets` holds the
 * values, encrypted with a password chosen on export (lib/password-box.ts).
 */
export const runEnvironmentFileSchema = z.object({
  type: z.literal(RUN_ENVIRONMENT_FILE_TYPE, {
    errorMap: () => ({ message: "This is not an environments file exported from WeTestCase" }),
  }),
  version: z.literal(1, {
    errorMap: () => ({ message: "This environments file has a version this app cannot read" }),
  }),
  environments: z
    .array(runEnvironmentSchema)
    .min(1, "There are no environments in this file")
    .max(100, "Import at most 100 environments at a time")
    .refine(
      (list) => new Set(list.map((env) => env.name)).size === list.length,
      "Each environment needs its own name",
    ),
  defaultEnvironmentName: z.string().nullish(),
  secrets: z.string().max(2_000_000).nullish(),
});

/** The password an export's secret values are encrypted with. */
export const runEnvironmentExportSchema = z.object({
  password: z.string().min(8, "Use at least 8 characters").max(200),
});

/** A file to import, with its password; without one its secrets come in blank. */
export const runEnvironmentImportSchema = runEnvironmentFileSchema.extend({
  password: z.string().max(200).nullish(),
});

export type RunEnvironmentImportOutput = z.output<typeof runEnvironmentImportSchema>;
export type RunEnvironmentFile = z.input<typeof runEnvironmentFileSchema>;
export type RunEnvironmentFileOutput = z.output<typeof runEnvironmentFileSchema>;

/**
 * A new project, with any run environments added in its form. They are
 * created with it, in one go; `defaultEnvironmentName` picks one of them as
 * the default (null for none), since none has an id yet.
 */
export const projectCreateSchema = z.intersection(
  projectSchema,
  z.object({
    environments: z
      .array(runEnvironmentSchema)
      .max(20)
      .default([])
      .refine(
        (list) => new Set(list.map((env) => env.name)).size === list.length,
        "Each environment needs its own name",
      ),
    defaultEnvironmentName: z.string().nullish(),
  }),
);

export type ProjectCreateInput = z.input<typeof projectCreateSchema>;
export type ProjectCreateOutput = z.output<typeof projectCreateSchema>;

export const automationScriptSchema = z.object({
  code: z
    .string()
    .max(100_000, "The script is too long")
    .refine((code) => code.trim().length > 0, "Write the script first"),
});

/**
 * "Explain with AI" on a script: the code as it is in the editor (saved or
 * not), the lines picked out, if any, and the conversation so far — the last
 * message is the person's question.
 */
export const scriptExplainSchema = z.object({
  code: z.string().max(100_000, "The script is too long").refine((code) => code.trim().length > 0, "There is no script to explain"),
  /** 1-based, inclusive. */
  lines: z
    .object({ from: z.number().int().min(1), to: z.number().int().min(1) })
    .refine((range) => range.to >= range.from)
    .nullish(),
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(8_000) }))
    .min(1)
    .max(20)
    .refine((messages) => messages.at(-1)?.role === "user", "Ask a question first"),
});
export type ScriptExplainInput = z.infer<typeof scriptExplainSchema>;

/**
 * Remind the PO to verify requirements: these ones, or every one still
 * waiting when none are given. An optional word from QA goes with it.
 */
export const verifyReminderSchema = z.object({
  requirementIds: z.array(z.string().min(1)).max(1000).optional(),
  note: z
    .string()
    .trim()
    .max(500, "Keep the message under 500 characters")
    .optional()
    .transform((value) => value || undefined),
});
export type VerifyReminderInput = z.infer<typeof verifyReminderSchema>;

/** Delete runs, and — when asked — the results they recorded on test cases. */
export const testRunDeleteSchema = z.object({
  runIds: z.array(z.string().min(1)).min(1, "Select a run").max(100),
  withResults: z.boolean().default(false),
});

export const testRunCreateSchema = z
  .object({
    environmentId: z.string().min(1, "Select an environment"),
    scope: z.enum(RUN_SCOPES).default("all"),
    /** One module (older clients) or several. */
    moduleId: z.string().optional(),
    moduleIds: z.array(z.string().min(1)).max(100).optional(),
    /** Parts of a module: only its cases in that sub-module. */
    subModules: z
      .array(z.object({ moduleId: z.string().min(1), name: trimmed(120).min(1) }))
      .max(200)
      .optional(),
    testCaseIds: z.array(z.string().min(1)).max(500).optional(),
    recordResults: z.boolean().default(true),
    /** An automated Web case whose script signs in before each Web case. */
    setupTestCaseId: z.string().nullish().transform((v) => v || undefined),
    /**
     * Sign in once for the whole run, and start every Web case signed in —
     * rather than run the sign-in script before each one.
     */
    signInOnce: z.boolean().default(true),
    /** One case at a time, in list order, for cases that depend on each other. */
    inOrder: z.boolean().default(false),
    ...liveViewFields,
  })
  .refine(
    (run) =>
      run.scope !== "module" ||
      Boolean(run.moduleId || run.moduleIds?.length || run.subModules?.length),
    {
      message: "Select at least one module",
      path: ["moduleIds"],
    },
  )
  .refine((run) => run.scope !== "cases" || Boolean(run.testCaseIds?.length), {
    message: "Select at least one test case",
    path: ["testCaseIds"],
  });

export type TestRunCreateInput = z.input<typeof testRunCreateSchema>;

const scenarioName = z
  .string()
  .trim()
  .min(1, "Name the scenario")
  .max(80, "Keep the name under 80 characters");

/** A new scenario: just its name; cases are added after. */
export const scenarioCreateSchema = z.object({ name: scenarioName });

export type ScenarioCreateInput = z.input<typeof scenarioCreateSchema>;

/** Rename a scenario, or replace its cases (in run order) and sign-in case. */
export const scenarioUpdateSchema = z.object({
  name: scenarioName.optional(),
  testCaseIds: z
    .array(z.string().min(1))
    .max(200, "A scenario runs up to 200 cases")
    .refine((ids) => new Set(ids).size === ids.length, "A case is in the list twice")
    .optional(),
  signInTestCaseId: z
    .string()
    .nullish()
    .transform((v) => (v === undefined ? undefined : v || null)),
});

export type ScenarioUpdateInput = z.input<typeof scenarioUpdateSchema>;

/** Run a scenario; without an environment, against the project's default. */
export const scenarioRunSchema = z.object({
  environmentId: z.string().min(1).optional(),
  /** Run even though no case signs in: QA was warned and chose to. */
  withoutSignIn: z.boolean().default(false),
});

export const scriptWritingSchema = z.object({
  environmentId: z.string().min(1, "Select an environment"),
  /** Where a Web script starts, relative to the Web base URL. */
  /** Blank means the environment's own start page. */
  startPath: startPathSchema,
  /** Anything the steps leave out, e.g. "the OTP on SIT is always 000000". */
  instructions: optionalText(2000),
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
  /**
   * A scenario this case is a later step of: each try runs the steps before
   * it first, in order, so the values they save() are there to read.
   */
  scenarioId: z.string().min(1).optional(),
  ...liveViewFields,
});

export type ScriptWritingInput = z.input<typeof scriptWritingSchema>;

/** Keep trying from an earlier script-writing job, with a hint from QA. */
export const scriptContinueSchema = z.object({
  jobId: z.string().min(1),
  hint: trimmed(2000).min(3, "Tell the AI what it got wrong or what it cannot see"),
  ...liveViewFields,
});

export type ScriptContinueInput = z.input<typeof scriptContinueSchema>;

/** Write scripts for several cases, one after another. */
export const scriptWritingBatchSchema = z.object({
  testCaseIds: z
    .array(z.string().min(1))
    .min(1, "Select at least one test case")
    .max(50, "Write at most 50 scripts at a time"),
  environmentId: z.string().min(1, "Select an environment"),
  /** Blank means the environment's own start page. */
  startPath: startPathSchema,
  instructions: optionalText(2000),
  /** Leave cases that already have a script alone. */
  skipScripted: z.boolean().default(true),
  /** Save a script that passed against the environment without waiting for review. */
  autoSave: z.boolean().default(true),
});

export type ScriptWritingBatchInput = z.input<typeof scriptWritingBatchSchema>;

/** Paths to open, one per line in the form; at most five per exploration. */
export const exploreAppSchema = z.object({
  environmentId: z.string().min(1, "Select an environment"),
  paths: z
    .array(
      z
        .string()
        .trim()
        .max(500)
        .transform((v) => (v.startsWith("/") ? v : `/${v}`)),
    )
    .min(1, "Give at least one page")
    .max(5, "Explore at most five pages at a time"),
  /** An automated case whose script signs in first, for pages behind login. */
  setupTestCaseId: z.string().nullish().transform((v) => v || undefined),
  /** The site the pages are on: the environment's Web or Admin base URL. */
  site: webSiteSchema.default("WEB"),
  depth: z.enum(GENERATION_DEPTHS).default("essential"),
  instructions: optionalText(2000),
  /** Blank means the server's default model. */
  model: z.enum(AI_MODELS).optional(),
});

export type ExploreAppInput = z.input<typeof exploreAppSchema>;

// ---------------------------------------------------------------------------
// List query params
// ---------------------------------------------------------------------------

export const testCaseQuerySchema = z.object({
  search: z.string().trim().optional(),
  moduleId: z.string().optional(),
  /** Within the module filter; "-" means cases with no sub-module. */
  subModule: z.string().trim().optional(),
  // An old link may name a type that is gone; it then filters nothing.
  testType: testTypeSchema.optional().catch(undefined),
  priority: prioritySchema.optional(),
  /** "NONE": not labelled yet. */
  polarity: z.enum([...CASE_POLARITIES, "NONE"]).optional(),
  /** "yes": only the project's key cases. */
  key: z.enum(["yes"]).optional(),
  status: executionStatusSchema.optional(),
  fixStatus: z.enum(["NONE", ...FIX_STATUSES]).optional(),
  platform: platformSchema.optional(),
  automated: z.enum(["yes", "no"]).optional(),
  /** How the case was made (see TEST_CASE_SOURCES). */
  source: z.enum(TEST_CASE_SOURCES).optional(),
  /** Only cases this person made. The list page passes the viewer's id for "Me". */
  createdById: z.string().min(1).optional(),
  /** "yes": a requirement it verifies changed since — the case may need updating. */
  requirementChanged: z.enum(["yes"]).optional(),
  /** "yes": approved by the QA Lead and not run yet — the cases ready for PMs to test. */
  readyToTest: z.enum(["yes"]).optional(),
  /** The latest result is the client's: "yes" any, "failed" Failed or Blocked. */
  clientFeedback: z.enum(["yes", "failed"]).optional(),
  sort: z
    .enum(["tcId", "testType", "priority", "module", "updatedAt"])
    .default("tcId"),
  order: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});

export type TestCaseQuery = z.output<typeof testCaseQuerySchema>;

/** The AI job history's filters and page, from its URL. */
export const aiJobHistoryQuerySchema = z.object({
  /** Summary, error or the person who started it. */
  q: z.string().trim().max(200).optional(),
  kind: z.enum(AI_JOB_KINDS).optional(),
  status: z.enum(AI_JOB_OUTCOMES).optional(),
  /** Started by this person. */
  by: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type AiJobHistoryQuery = z.output<typeof aiJobHistoryQuerySchema>;

/**
 * One question to the requirements chat, with the conversation so far. The
 * conversation lives in the browser only; each question sends it whole.
 * Files and mentioned documents ride on the question itself, not the history.
 */
export const aiChatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(20_000),
      }),
    )
    .min(1)
    .max(40, "This conversation is long — start a new chat.")
    .refine((messages) => messages[messages.length - 1]?.role === "user", {
      message: "The last message must be a question.",
    }),
  /** Files attached to the question: images as base64, text read in the browser. */
  attachments: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("image"),
          name: z.string().max(200),
          mediaType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
          data: z.string().max(3_000_000),
        }),
        z.object({
          kind: z.literal("text"),
          name: z.string().max(200),
          text: z.string().max(40_000),
        }),
      ]),
    )
    .max(4)
    .optional(),
  /** Project documents whose full text goes with the question. */
  docIds: z.array(z.string().min(1)).max(3).optional(),
  /** The tab it was asked from, so "these" can mean that tab's rows. */
  tab: z.enum(["requirements", "drafts"]).optional(),
  model: z.enum(AI_MODELS).optional(),
  effort: z.enum(["low", "medium", "high"]).optional(),
  thinking: z.boolean().optional(),
});

export type AiChatInput = z.infer<typeof aiChatSchema>;

/**
 * Ask AI from any page: the chat's question, and where the person is — the
 * server reads the project, test case or run from the path, and checks access.
 */
const pickedLinesSchema = z.object({ from: z.number().int().min(1), to: z.number().int().min(1) });

/**
 * Something the person picked on the page to ask about, as in WePlanner:
 * a failed run result — the whole of it, its screenshot, or lines of its
 * script — what the AI made of writing a case's script, or lines of it, or a
 * test case or one part of it.
 */
export const assistantRefSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("run-item"),
    itemId: z.string().min(1),
    /** As the chip shows it, e.g. "TC-11 · lines 42–47". */
    label: z.string().trim().min(1).max(160),
    focus: z.enum(["result", "script", "screenshot"]).optional(),
    /** Lines of the script that ran, 1-based. */
    lines: pickedLinesSchema.optional(),
    /** Which of the run's files, for a screenshot. */
    shot: z.number().int().min(0).optional(),
  }),
  z.object({
    /** A "write with AI" job on a case: its outcome, its script and its last try. */
    kind: z.literal("ai-script"),
    jobId: z.string().min(1),
    label: z.string().trim().min(1).max(160),
    focus: z.enum(["result", "script"]).optional(),
    /** Lines of the script the AI wrote, 1-based. */
    lines: pickedLinesSchema.optional(),
  }),
  z.object({
    /** A test case, or one part of it — to ask about it or have it changed. */
    kind: z.literal("test-case"),
    testCaseId: z.string().min(1),
    label: z.string().trim().min(1).max(160),
    field: z.enum(["preconditions", "steps", "expectedResult", "requirements"]).optional(),
  }),
]);

export type AssistantRef = z.infer<typeof assistantRefSchema>;

export const assistantSchema = aiChatSchema.omit({ docIds: true, tab: true }).extend({
  page: z.object({
    path: z.string().trim().max(500),
    /** The page's query string, e.g. the list's filters. */
    search: z.string().trim().max(1000).optional(),
  }),
  refs: z.array(assistantRefSchema).max(3).optional(),
  /** The person confirms each change on a card; otherwise changes are done at once. */
  askFirst: z.boolean().optional(),
});

export type AssistantInput = z.infer<typeof assistantSchema>;

const actionText = (max: number) => z.string().trim().max(max).optional();

/**
 * What the assistant may propose. Nothing runs until the person confirms the
 * card; then the app calls the route its own button uses.
 */
export const assistantActionSchema = z
  .union([
  z.object({
    type: z.literal("open"),
    label: z.string().trim().min(1).max(120),
    path: z.string().trim().regex(/^\/(dashboard|projects)(\/|$|\?)/, "Only app pages"),
  }),
  z.object({
    // Written as a draft: it becomes a test case when QA accepts it in Review drafts.
    type: z.literal("create_test_case"),
    projectId: z.string().min(1),
    moduleName: z.string().trim().min(1).max(120),
    subModule: actionText(120),
    title: z.string().trim().min(3).max(500),
    preconditions: actionText(4000),
    steps: actionText(8000),
    expectedResult: actionText(4000),
    openQuestions: actionText(4000),
    priority: prioritySchema.optional(),
    testType: testTypeSchema.optional(),
    polarity: z.enum(CASE_POLARITIES).optional(),
    requirementIds: z.array(z.string().min(1)).max(20).optional(),
    tcIdPrefix: z.string().trim().max(60).optional(),
  }),
  z.object({
    type: z.literal("update_test_case"),
    testCaseId: z.string().min(1),
    changes: z
      .object({
        title: z.string().trim().min(3).max(500).optional(),
        preconditions: actionText(4000),
        steps: actionText(8000),
        expectedResult: actionText(4000),
        priority: prioritySchema.optional(),
      })
      .refine((changes) => Object.keys(changes).length > 0, "Nothing to change"),
  }),
  z.object({
    // Through the edit form's route: new text un-verifies it for the PO to check.
    type: z.literal("update_requirement"),
    requirementId: z.string().min(1),
    changes: z
      .object({
        title: z.string().trim().min(3).max(500).optional(),
        description: actionText(8000),
        acceptanceCriteria: actionText(8000),
        openQuestions: z.string().trim().max(4000).optional(),
      })
      .refine((changes) => Object.keys(changes).length > 0, "Nothing to change"),
  }),
  z.object({
    type: z.literal("create_user"),
    name: z.string().trim().min(2).max(120),
    username: z.string().trim().min(3).max(30),
    email: z.string().trim().max(200),
    role: roleSchema,
  }),
  z.object({
    type: z.literal("update_user"),
    userId: z.string().min(1),
    changes: z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        role: roleSchema.optional(),
        isActive: z.boolean().optional(),
      })
      .refine((changes) => Object.keys(changes).length > 0, "Nothing to change"),
  }),
  z.object({
    type: z.literal("create_project"),
    name: z.string().trim().min(2).max(160),
    description: actionText(2000),
    productOwnerId: z.string().min(1),
    memberIds: z.array(z.string().min(1)).max(50).optional(),
    platforms: z.array(platformSchema).min(1).optional(),
  }),
  z.object({
    type: z.literal("add_project_members"),
    projectId: z.string().min(1),
    userIds: z.array(z.string().min(1)).min(1).max(50),
  }),
  z.object({
    type: z.literal("update_script"),
    testCaseId: z.string().min(1),
    /** The whole script, as the editor holds it. */
    code: z.string().min(1).max(60_000),
    /** What changed, in a line. */
    note: z.string().trim().max(300).optional(),
  }),
  z.object({
    // Through the Automation card's route: the AI picks up from where a
    // "write with AI" job stopped, with this hint, for three more tries.
    type: z.literal("keep_trying"),
    testCaseId: z.string().min(1),
    jobId: z.string().min(1),
    hint: z.string().trim().min(3).max(2000),
  }),
  z.object({
    type: z.literal("record_result"),
    testCaseId: z.string().min(1),
    status: z.enum(["PASSED", "FAILED", "BLOCKED"]),
    actualResult: actionText(4000),
    comment: actionText(2000),
  }),
  z.object({
    type: z.literal("add_comment"),
    testCaseId: z.string().min(1),
    body: z.string().trim().min(1).max(4000),
  }),
  z.object({
    type: z.literal("ask_po"),
    testCaseId: z.string().min(1).optional(),
    requirementId: z.string().min(1).optional(),
    body: z.string().trim().min(1).max(4000),
  }),
  ])
  .superRefine((action, ctx) => {
    if (action.type === "ask_po" && Boolean(action.testCaseId) === Boolean(action.requirementId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Ask about one test case or one requirement" });
    }
  });

export type AssistantAction = z.infer<typeof assistantActionSchema>;
export type AiChatMessage = AiChatInput["messages"][number];
export type AiChatAttachment = NonNullable<AiChatInput["attachments"]>[number];
export type AiChatEffort = NonNullable<AiChatInput["effort"]>;

/**
 * One line of the chat's answer stream (newline-delimited JSON): text as it
 * is written, the turn's token counts, or an error that ends it.
 */
export type AiChatEvent =
  | { type: "text"; text: string }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "error"; message: string };

/** The assistant's stream: first the links its codes make (TC IDs, requirement codes → app paths). */
export type AssistantEvent =
  | AiChatEvent
  | {
      type: "links";
      links: Record<string, string>;
      /** People the answer may name by id, so cards show names, not ids. */
      people?: { id: string; name: string; role: string }[];
    };

/** A comment, question or reply to tidy up before it is posted. */
export const improveWritingSchema = z.object({
  text: z.string().trim().min(1, "Write something first").max(5_000, "Too long to improve at once (5,000 characters)"),
});

export type ImproveWritingInput = z.infer<typeof improveWritingSchema>;

// ---------------------------------------------------------------------------
// Asking a person during a run
// ---------------------------------------------------------------------------

/** A script's ask("Enter the SMS code"), sent by the test process. */
export const runPromptCreateSchema = z.object({
  /** The case asking, e.g. "TC-LOGIN-0001". */
  label: z.string().trim().min(1).max(120),
  question: z.string().trim().min(1).max(500),
  /** How long the script waits for an answer. */
  timeoutSeconds: z.number().int().min(10).max(600).default(180),
});

export type RunPromptCreateInput = z.input<typeof runPromptCreateSchema>;

/** What QA typed into the box. */
export const runPromptAnswerSchema = z.object({
  answer: z.string().max(500).refine((v) => v.trim().length > 0, "Type the value the test asks for"),
});

// ---------------------------------------------------------------------------
// IA
// ---------------------------------------------------------------------------

const iaText = (max: number) => z.string().trim().max(max).default("");

/** An IA item's text, as QA edits it. */
export const iaItemFieldsSchema = z.object({
  name: z.string().trim().min(1, "Name the item").max(300),
  changeType: iaText(40),
  description: iaText(5000),
  navigationPath: iaText(1000),
  steps: iaText(10000),
  nextScreen: iaText(1000),
  rules: iaText(10000),
  userRole: iaText(300),
  priority: iaText(40),
  openQuestions: iaText(5000),
});

export type IaItemFieldsInput = z.input<typeof iaItemFieldsSchema>;

/** A new item: the last child of its parent, or a new module at the end. */
export const iaAddItemSchema = iaItemFieldsSchema.extend({
  parentCode: z.string().trim().min(1).nullish().transform((value) => value || null),
});

export type IaAddItemInput = z.input<typeof iaAddItemSchema>;

export const iaUpdateItemSchema = iaItemFieldsSchema.partial();

export type IaUpdateItemInput = z.input<typeof iaUpdateItemSchema>;

/** Move an item among its siblings: 0 puts it first. The items under it go along. */
export const iaMoveItemSchema = z.object({
  position: z.number().int().min(0).max(10_000),
});

export type IaMoveItemInput = z.input<typeof iaMoveItemSchema>;

/** Draft the IA from these documents (PRDs as background, the rest read). */
export const iaDraftSchema = z.object({
  docIds: z.array(z.string().min(1)).min(1, "Pick at least one document").max(20),
  /**
   * The documents describe the whole product: an item of the current IA they
   * no longer mention is proposed for removal. Off, the draft only adds and
   * updates — for documents that cover part of the product.
   */
  removeUnmentioned: z.boolean().default(false),
  model: z.enum(AI_MODELS).optional(),
  instructions: z.string().trim().max(2000).optional(),
});

export type IaDraftInput = z.input<typeof iaDraftSchema>;

/** Apply a proposal, leaving out the changes QA rejected (by Item ID). */
export const iaApplySchema = z.object({
  reject: z.array(z.string().min(1)).max(2000).default([]),
});

export type IaApplyInput = z.input<typeof iaApplySchema>;

export const iaLevelSchema = z.enum(IA_LEVELS);
