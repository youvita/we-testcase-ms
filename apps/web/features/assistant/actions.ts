import { z } from "zod";
import { assistantActionSchema, CASE_POLARITIES, PLATFORMS, PRIORITIES, splitNegativeType, TEST_TYPES, type AssistantAction } from "@wetestcase/dto";

import { PLATFORM_LABELS, ROLE_LABELS, ROLE_VALUES, type Role } from "@/lib/constants";
import { canAnswerPo } from "@/lib/permissions";
import { api } from "@/utils/api-client";

/**
 * The actions Ask AI proposes, read out of its answer. The model writes each
 * as an ```action block (see services/assistant.service.ts); the panel shows
 * it as a card whose fields can be changed, and nothing runs until the person
 * confirms — then it goes through the same API route the app's own button
 * uses, with that route's permission checks.
 */

export type ReplyPart =
  | { kind: "text"; text: string }
  /** A question before acting, with answers to click: "Which role?" → QA. */
  | { kind: "ask"; question: string; options: string[] }
  | { kind: "action"; index: number; action: AssistantAction }
  | { kind: "invalid"; index: number; reason: string };

export type Person = { id: string; name: string; role: string };

/**
 * A fenced block: ```action / ```ask as asked for — and, as a model may
 * write them, on one line, as ```json, or with no language.
 */
const FENCE = /```[ \t]*([a-z]*)[ \t]*\n?([\s\S]*?)```/gi;
/** A line that is nothing but a question's or an action's JSON, written without a fence. */
const BARE = /^[ \t]*(\{[ \t]*"(?:question|type)"[ \t]*:.*\})[ \t]*$/gm;

const askSchema = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(80)).max(8).default([]),
});

type Block = { kind: "ask"; question: string; options: string[] } | { kind: "action"; value: unknown } | null;

/** What a block holds: a question, an action, or neither (then it is left as text). */
function readBlock(language: string, body: string): Block {
  const lang = language.toLowerCase();
  if (lang && lang !== "action" && lang !== "ask" && lang !== "json") return null;
  let value: unknown;
  try {
    value = JSON.parse(body.trim());
  } catch {
    // Asked for as an action, but unreadable: say so rather than show it.
    return lang === "action" ? { kind: "action", value: undefined } : null;
  }
  if (!value || typeof value !== "object") return null;
  if ("question" in value) {
    const ask = askSchema.safeParse(value);
    return ask.success ? { kind: "ask", question: ask.data.question, options: ask.data.options } : null;
  }
  if ("type" in value || lang === "action") return { kind: "action", value };
  return null;
}

/** Leftovers of a block written wrong: a fence line on its own, or a stray backtick. */
const tidy = (text: string) =>
  text.replace(/^[ \t]*(?:`{1,2}|```[ \t]*(?:action|ask|json))[ \t]*$/gim, "").trim();

/**
 * The answer as text, questions and action cards, in order. While it is
 * still coming, a block not yet closed is left out rather than shown raw.
 */
export function splitReply(text: string, streaming = false): ReplyPart[] {
  const source = streaming ? text.replace(/```[ \t]*(?:action|ask|json)?[^`]*$/i, "") : text;
  const parts: ReplyPart[] = [];
  let buffer = "";
  let index = 0;

  const flush = () => {
    const shown = tidy(buffer);
    // Nothing but leftovers of a block written wrong (a stray backtick): not shown.
    if (shown && /[\p{L}\p{N}]/u.test(shown)) parts.push({ kind: "text", text: shown });
    buffer = "";
  };
  const emit = (block: NonNullable<Block>) => {
    flush();
    if (block.kind === "ask") {
      parts.push(block);
      return;
    }
    const parsed = assistantActionSchema.safeParse(splitNegativeType(block.value));
    parts.push(
      block.value === undefined
        ? { kind: "invalid", index, reason: "The proposed action could not be read" }
        : parsed.success
          ? { kind: "action", index, action: parsed.data }
          : { kind: "invalid", index, reason: parsed.error.issues[0]?.message ?? "Not a known action" },
    );
    index += 1;
  };
  /** Text between blocks, where a question or action may stand without its fence. */
  const addText = (segment: string) => {
    let last = 0;
    for (const match of segment.matchAll(BARE)) {
      const block = readBlock("json", match[1]!);
      if (!block) continue;
      buffer += segment.slice(last, match.index);
      last = (match.index ?? 0) + match[0].length;
      emit(block);
    }
    buffer += segment.slice(last);
  };

  let last = 0;
  for (const match of source.matchAll(FENCE)) {
    addText(source.slice(last, match.index));
    last = (match.index ?? 0) + match[0].length;
    const block = readBlock(match[1] ?? "", match[2] ?? "");
    // Some other code block: it stays part of the text.
    if (block) emit(block);
    else buffer += match[0];
  }
  addText(source.slice(last));
  flush();
  return parts;
}

/** A TC ID or code for an id, from the answer's links: …/test-cases/<id> → "TC-12". */
export function labelFor(id: string | undefined, links: Record<string, string>) {
  if (!id) return null;
  const found = Object.entries(links).find(([, path]) => path.endsWith(`/${id}`) || path.endsWith(`focus=${id}`));
  return found?.[0] ?? null;
}

// ---------------------------------------------------------------------------
// The card: a title, and the fields that can be changed before confirming
// ---------------------------------------------------------------------------

type Option = { value: string; label: string };

export type Field =
  | { key: string; label: string; kind: "text" | "textarea" | "code"; required?: boolean }
  | { key: string; label: string; kind: "select"; options: Option[]; required?: boolean }
  /** Typed by the person on the card; never part of what the AI wrote. */
  | { key: string; label: string; kind: "password"; required: true }
  /** Shown, not edited: people by name. */
  | { key: string; label: string; kind: "people" }
  /** Shown, not edited: requirement ids by code. */
  | { key: string; label: string; kind: "requirements" };

const titleCase = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ");
const options = (values: readonly string[], label: (value: string) => string = titleCase): Option[] =>
  values.map((value) => ({ value, label: label(value) }));
const ROLE_OPTIONS = options(ROLE_VALUES, (role) => ROLE_LABELS[role as Role]);

/** A field's value on the action: "title", or "changes.title". */
export function getField(action: AssistantAction, key: string): unknown {
  return key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], action);
}

/** The action with one field changed. */
export function setField(action: AssistantAction, key: string, value: unknown): AssistantAction {
  const [head, tail] = key.split(".") as [string, string | undefined];
  if (!tail) return { ...action, [head]: value } as AssistantAction;
  const inner = (action as Record<string, unknown>)[head] as Record<string, unknown>;
  return { ...action, [head]: { ...inner, [tail]: value } } as AssistantAction;
}

/** The card: its title, the button, and the fields that can be changed. */
export function describe(action: AssistantAction, links: Record<string, string>, people: Person[] = []) {
  const tc = (id: string) => labelFor(id, links) ?? "the test case";
  const person = (id: string) => people.find((p) => p.id === id)?.name ?? "the user";
  const owners = people.filter((p) => canAnswerPo(p.role)).map((p) => ({ value: p.id, label: p.name }));
  /** Only the changes the AI proposed, for an edit. */
  const changed = (keys: string[], changes: Record<string, unknown>) => keys.filter((key) => changes[key] !== undefined);

  switch (action.type) {
    case "open":
      return { title: `Open ${action.label}`, confirm: "Open", fields: [] as Field[] };
    case "create_test_case":
      // A draft: it gets its TC ID when QA accepts it in Review drafts.
      return {
        title: "Draft a test case",
        confirm: "Send to Review drafts",
        fields: [
          { key: "title", label: "Title", kind: "text", required: true },
          { key: "moduleName", label: "Module", kind: "text", required: true },
          { key: "requirementIds", label: "Verifies", kind: "requirements" },
          { key: "preconditions", label: "Preconditions", kind: "textarea" },
          { key: "steps", label: "Steps", kind: "textarea" },
          { key: "expectedResult", label: "Expected result", kind: "textarea" },
          { key: "openQuestions", label: "Open questions", kind: "textarea" },
          { key: "priority", label: "Priority", kind: "select", options: options(PRIORITIES) },
          { key: "testType", label: "Type", kind: "select", options: options(TEST_TYPES) },
          { key: "polarity", label: "Positive or negative", kind: "select", options: options(CASE_POLARITIES) },
        ] as Field[],
      };
    case "update_test_case": {
      const labels: Record<string, Field> = {
        title: { key: "changes.title", label: "Title", kind: "text", required: true },
        preconditions: { key: "changes.preconditions", label: "Preconditions", kind: "textarea" },
        steps: { key: "changes.steps", label: "Steps", kind: "textarea" },
        expectedResult: { key: "changes.expectedResult", label: "Expected result", kind: "textarea" },
        priority: { key: "changes.priority", label: "Priority", kind: "select", options: options(PRIORITIES) },
      };
      return {
        title: `Edit ${tc(action.testCaseId)}`,
        confirm: "Save changes",
        fields: changed(Object.keys(labels), action.changes).map((key) => labels[key]!),
      };
    }
    case "update_requirement": {
      const labels: Record<string, Field> = {
        title: { key: "changes.title", label: "Title", kind: "text", required: true },
        description: { key: "changes.description", label: "Description", kind: "textarea" },
        acceptanceCriteria: { key: "changes.acceptanceCriteria", label: "Acceptance criteria", kind: "textarea" },
        openQuestions: { key: "changes.openQuestions", label: "Open questions", kind: "textarea" },
      };
      return {
        title: `Edit ${labelFor(action.requirementId, links) ?? "the requirement"}`,
        confirm: "Save changes",
        fields: changed(Object.keys(labels), action.changes).map((key) => labels[key]!),
      };
    }
    case "update_script":
      return {
        title: `Save the fixed script to ${tc(action.testCaseId)}`,
        confirm: "Save script",
        fields: [
          { key: "note", label: "What changed", kind: "text" },
          { key: "code", label: "Script", kind: "code", required: true },
        ] as Field[],
      };
    case "keep_trying":
      return {
        title: `Send the AI back to the script of ${tc(action.testCaseId)}`,
        confirm: "Keep trying",
        fields: [{ key: "hint", label: "What the AI should know", kind: "textarea", required: true }] as Field[],
      };
    case "record_result":
      return {
        title: `Record a result on ${tc(action.testCaseId)}`,
        confirm: "Record",
        fields: [
          { key: "status", label: "Result", kind: "select", options: options(["PASSED", "FAILED", "BLOCKED"]), required: true },
          { key: "actualResult", label: "Actual result", kind: "textarea" },
          { key: "comment", label: "Comment", kind: "textarea" },
        ] as Field[],
      };
    case "add_comment":
      return {
        title: `Comment on ${tc(action.testCaseId)}`,
        confirm: "Post",
        fields: [{ key: "body", label: "Comment", kind: "textarea", required: true }] as Field[],
      };
    case "ask_po":
      return {
        title: `Ask the PO about ${action.testCaseId ? tc(action.testCaseId) : (labelFor(action.requirementId, links) ?? "the requirement")}`,
        confirm: "Ask",
        fields: [{ key: "body", label: "Question", kind: "textarea", required: true }] as Field[],
      };
    case "create_user":
      return {
        title: "Create a user",
        confirm: "Create user",
        fields: [
          { key: "name", label: "Name", kind: "text", required: true },
          { key: "username", label: "Username", kind: "text", required: true },
          { key: "email", label: "Email", kind: "text", required: true },
          { key: "role", label: "Role", kind: "select", options: ROLE_OPTIONS, required: true },
          { key: "password", label: "Password (optional — left empty, one is made for you; never sent to the AI)", kind: "password", required: true },
        ] as Field[],
      };
    case "update_user": {
      const labels: Record<string, Field> = {
        name: { key: "changes.name", label: "Name", kind: "text", required: true },
        role: { key: "changes.role", label: "Role", kind: "select", options: ROLE_OPTIONS },
        isActive: {
          key: "changes.isActive",
          label: "Account",
          kind: "select",
          options: [
            { value: "true", label: "Active" },
            { value: "false", label: "Disabled" },
          ],
        },
      };
      return {
        title: `Change ${person(action.userId)}`,
        confirm: "Save",
        fields: changed(Object.keys(labels), action.changes).map((key) => labels[key]!),
      };
    }
    case "create_project":
      return {
        title: "Create a project",
        confirm: "Create project",
        fields: [
          { key: "name", label: "Name", kind: "text", required: true },
          { key: "description", label: "Description", kind: "textarea" },
          owners.length
            ? { key: "productOwnerId", label: "Product owner", kind: "select", options: owners, required: true }
            : { key: "productOwnerId", label: "Product owner", kind: "people" },
          { key: "memberIds", label: "People in charge", kind: "people" },
          { key: "platforms", label: "Platforms", kind: "people" },
        ] as Field[],
      };
    case "add_project_members":
      return {
        title: "Add people to the project",
        confirm: "Add",
        fields: [{ key: "userIds", label: "People", kind: "people" }] as Field[],
      };
  }
}

/** Done without a card to confirm: every change. Opening a page waits for a click. */
export const runsAtOnce = (action: AssistantAction) => action.type !== "open";

/**
 * A new user's first password, made here: random, shown once to the person
 * who created the account, never sent to the AI or kept in the chat.
 */
export function temporaryPassword(length = 12) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

const PAST: Record<string, string> = {
  Create: "Created",
  Draft: "Drafted",
  Edit: "Edited",
  Change: "Changed",
  Record: "Recorded",
  Comment: "Commented",
  Ask: "Asked",
  Save: "Saved",
  Send: "Sent",
  Add: "Added",
  Open: "Opened",
};

/** What was done, as a line for the chat: "Changed Tester Boom — Name: Boom". */
export function summarise(action: AssistantAction, links: Record<string, string>, people: Person[] = []) {
  const card = describe(action, links, people);
  const parts = card.fields.flatMap((field) => {
    if (field.kind === "password") return [];
    const value = getField(action, field.key);
    if (value === undefined || value === null || value === "") return [];
    if (field.kind === "code") return [`${field.label}: updated`];
    let text =
      field.kind === "people"
        ? shownValue(value, people)
        : field.kind === "requirements"
          ? requirementCodes(value, links)
        : field.kind === "select"
          ? (field.options.find((option) => option.value === String(value))?.label ?? String(value))
          : String(value).replace(/\s+/g, " ");
    if (text.length > 80) text = `${text.slice(0, 77)}…`;
    return [`${field.label}: ${text}`];
  });
  // "Change Tester Boom" on the card; "Changed Tester Boom" once done.
  const done = card.title.replace(/^(\w+)/, (verb) => PAST[verb] ?? verb);
  return parts.length ? `${done} — ${parts.join(" · ")}` : done;
}

/** Requirement ids as their codes, from the answer's links. */
export function requirementCodes(value: unknown, links: Record<string, string>) {
  const ids = Array.isArray(value) ? value.map(String) : [];
  // Ask AI cites a requirement by id, or by code where it only saw codes.
  return ids.map((id) => labelFor(id, links) ?? (id in links ? id : "a requirement")).join(", ");
}

/** A shown-only value, in words: ids as names, platforms as written. */
export function shownValue(value: unknown, people: Person[]) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list
    .map((item) => {
      const text = String(item);
      if ((PLATFORMS as readonly string[]).includes(text)) return PLATFORM_LABELS[text as (typeof PLATFORMS)[number]];
      return people.find((p) => p.id === text)?.name ?? text;
    })
    .join(", ");
}

type Created = { id: string };
type CaseForEdit = {
  moduleId: string;
  subModule: string | null;
  tcId: string;
  title: string;
  preconditions: string | null;
  steps: string | null;
  expectedResult: string | null;
  openQuestions: string | null;
  testType: string;
  priority: string;
  platform: string;
  site: string | null;
};
type RequirementForEdit = {
  code: string;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  openQuestions: string | null;
  section: string | null;
};
type ProjectForEdit = {
  name: string;
  description: string | null;
  version: string | null;
  status: string;
  productOwnerId: string;
  platforms: string[];
  startDate: string | null;
  endDate: string | null;
  members: { id: string }[];
};

/**
 * Do it, through the route the app's button uses. Returns what was done and
 * where to go to see it, if anywhere. `secret` is what the person typed on the
 * card that the AI never saw (a new user's password).
 */
export async function runAction(
  action: AssistantAction,
  projectId: string | null,
  secret?: { password?: string },
): Promise<{ done: string; path?: string; password?: string }> {
  switch (action.type) {
    case "open":
      return { done: "Opened", path: action.path };
    case "create_test_case": {
      const { type: _type, projectId: target, ...body } = action;
      const created = await api.post<Created>(`/api/projects/${target}/test-case-drafts`, body);
      return {
        done: "Sent to Review drafts",
        path: `/projects/${target}/requirements?tab=drafts&focus=${created.id}`,
      };
    }
    case "update_test_case": {
      // The route takes the whole case: what it has now, with the changes.
      const current = await api.get<CaseForEdit>(`/api/test-cases/${action.testCaseId}`);
      await api.patch(`/api/test-cases/${action.testCaseId}`, {
        moduleId: current.moduleId,
        subModule: current.subModule ?? "",
        tcId: current.tcId,
        title: current.title,
        preconditions: current.preconditions ?? "",
        steps: current.steps ?? "",
        expectedResult: current.expectedResult ?? "",
        openQuestions: current.openQuestions ?? "",
        testType: current.testType,
        priority: current.priority,
        platform: current.platform,
        ...(current.site ? { site: current.site } : {}),
        ...action.changes,
      });
      return { done: "Saved" };
    }
    case "update_requirement": {
      // The route takes the whole requirement: what it has now, with the changes.
      // New text takes its Verified mark off, for the PO to check again.
      const current = await api.get<RequirementForEdit>(`/api/requirements/${action.requirementId}`);
      await api.patch(`/api/requirements/${action.requirementId}`, {
        code: current.code,
        title: current.title,
        description: current.description ?? "",
        acceptanceCriteria: current.acceptanceCriteria ?? "",
        openQuestions: current.openQuestions ?? "",
        section: current.section ?? "",
        ...action.changes,
      });
      return { done: "Saved", path: projectId ? `/projects/${projectId}/requirements?tab=requirements&focus=${action.requirementId}` : undefined };
    }
    case "update_script":
      // Saved as a draft: it counts once a run of it passes.
      await api.put(`/api/test-cases/${action.testCaseId}/script`, { code: action.code });
      return { done: "Script saved — run the case again to check it" };
    case "keep_trying":
      // The Automation card follows the new job once the page refreshes.
      await api.post(`/api/test-cases/${action.testCaseId}/script/continue`, {
        jobId: action.jobId,
        hint: action.hint,
      });
      return { done: "The AI is picking up from where it stopped — follow it on the Automation card" };
    case "record_result":
      await api.post(`/api/test-cases/${action.testCaseId}/executions`, {
        status: action.status,
        actualResult: action.actualResult ?? "",
        comment: action.comment ?? "",
      });
      return { done: "Recorded" };
    case "add_comment":
      await api.post(`/api/test-cases/${action.testCaseId}/comments`, { body: action.body });
      return { done: "Posted" };
    case "ask_po":
      if (action.testCaseId) {
        await api.post(`/api/test-cases/${action.testCaseId}/comments`, { body: action.body, question: true });
      } else {
        if (!projectId) throw new Error("Open the project first.");
        await api.post(`/api/projects/${projectId}/po-questions`, { body: action.body, requirementId: action.requirementId });
      }
      return { done: "Asked" };
    case "create_user": {
      const { type: _type, ...body } = action;
      // Typed on the card, or made here: either way the AI never sees it.
      const password = secret?.password || temporaryPassword();
      await api.post("/api/users", { ...body, password });
      return { done: `Created ${action.name}`, password: secret?.password ? undefined : password };
    }
    case "update_user":
      await api.patch(`/api/users/${action.userId}`, action.changes);
      return { done: "Saved" };
    case "create_project": {
      const { type: _type, ...body } = action;
      const created = await api.post<Created>("/api/projects", { ...body, environments: [] });
      return { done: `Created ${action.name}`, path: `/projects/${created.id}` };
    }
    case "add_project_members": {
      // The route takes the whole project: what it has now, with the people added.
      const current = await api.get<ProjectForEdit>(`/api/projects/${action.projectId}`);
      await api.patch(`/api/projects/${action.projectId}`, {
        name: current.name,
        description: current.description ?? "",
        version: current.version ?? "",
        status: current.status,
        productOwnerId: current.productOwnerId,
        platforms: current.platforms,
        startDate: current.startDate ? current.startDate.slice(0, 10) : "",
        endDate: current.endDate ? current.endDate.slice(0, 10) : "",
        memberIds: [...current.members.map((member) => member.id), ...action.userIds],
      });
      return { done: "Added" };
    }
  }
}
