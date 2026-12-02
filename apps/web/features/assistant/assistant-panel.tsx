"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowUp,
  Bot,
  Check,
  CircleStop,
  ExternalLink,
  Eye,
  MousePointerClick,
  Loader2,
  Paperclip,
  Plus,
  SquarePen,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { assistantActionSchema } from "@wetestcase/dto";
import type {
  AiChatAttachment,
  AssistantAction,
  AssistantEvent,
  AssistantInput,
  AssistantRef,
  ClaudeConnectionStatus,
} from "@wetestcase/dto";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ClaudeConnectionDialog } from "@/features/ai/components/claude-connection-dialog";
import { ChatHistoryMenu } from "@/features/requirements/components/chat/chat-history-menu";
import { ChatMarkdown } from "@/features/requirements/components/chat/chat-markdown";
import { ChatMenu } from "@/features/requirements/components/chat/chat-menu";
import {
  DEFAULT_SETTINGS,
  chatScope,
  loadCurrent,
  loadHistory,
  loadSettings,
  saveCurrent,
  saveHistory,
  saveSettings,
  toHistory,
  toPastChat,
  type ChatSettings,
  type ChatTurn,
  type PastChat,
} from "@/features/requirements/components/chat/chat-store";
import { withBasePath } from "@/lib/base-path";
import { cn } from "@/lib/utils";
import { api, errorMessage } from "@/utils/api-client";

import {
  describe,
  getField,
  runAction,
  runsAtOnce,
  setField,
  requirementCodes,
  shownValue,
  splitReply,
  summarise,
  type Field,
  type Person,
} from "./actions";

/** Where the person is, as the panel knows it from the path. */
function readPath(pathname: string) {
  const project = /\/projects\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  const rest = project?.[2] ?? "";
  const section = !project
    ? /\/dashboard/.test(pathname)
      ? "dashboard"
      : /\/admin\/users/.test(pathname)
        ? "users"
        : "projects"
    : /^test-cases\/(?!trash)[^/]+/.test(rest)
      ? "test-case"
      : /^automation\/runs\//.test(rest)
        ? "run"
        : (rest.split("/")[0] || "project");
  return { projectId: project?.[1] ?? null, section };
}

const SUGGESTIONS: Record<string, string[]> = {
  dashboard: [
    "I'm new here — how do I get started, step by step?",
    "Which of my projects needs attention first, and why?",
    "Summarise testing progress across my projects.",
    "How do I send the UAT checklist to a client?",
  ],
  projects: [
    "I'm new here — how do I get started, step by step?",
    "Which project has the most failed test cases?",
    "Create a new project",
  ],
  users: [
    "Create a new user",
    "Who has not been added to any project?",
    "Disable the account of someone who left.",
  ],
  project: [
    "What's the next step for this project?",
    "What is the state of testing in this project?",
    "Which high-priority cases have failed?",
    "What should I test next?",
  ],
  "test-cases": [
    "Which failed cases are high priority?",
    "Are there duplicate test cases?",
    "Write test cases for ",
  ],
  "test-case": [
    "Improve this case's steps and expected result.",
    "Write a negative test case for this one.",
    "Summarise the discussion and what is still open.",
    "Why might this case be failing?",
  ],
  requirements: [
    "Which requirements are not ready to verify yet, and why?",
    "Which requirements have no test case yet?",
    "List the open questions to ask the PO.",
  ],
  drafts: ["Which drafts cannot be accepted yet, and why?"],
  automation: ["Which test cases have no automation script yet?", "Which cases failed in the last run?"],
  run: [
    "Group these failures by their likely cause.",
    "Which failures look like the script is wrong, not the product?",
  ],
  environments: ["Which variables does a login script usually need?"],
  failed: ["Group the failed cases by module and cause.", "Which failures should the developers look at first?"],
};

const MAX_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_CHARS = 40_000;
const MAX_COMPOSER_HEIGHT = 200;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
const TEXT_EXTENSIONS = /\.(txt|md|csv|tsv|json|log|xml|html?|ya?ml)$/i;

type Pending = AiChatAttachment & { sizeKb: number };

async function toAttachment(file: File): Promise<Pending | string> {
  const sizeKb = file.size / 1024;
  if ((IMAGE_TYPES as readonly string[]).includes(file.type)) {
    if (file.size > MAX_IMAGE_BYTES) return `${file.name} is over 2 MB.`;
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return {
      kind: "image",
      name: file.name,
      mediaType: file.type as (typeof IMAGE_TYPES)[number],
      data: url.slice(url.indexOf(",") + 1),
      sizeKb,
    };
  }
  if (file.type.startsWith("text/") || TEXT_EXTENSIONS.test(file.name)) {
    const text = await file.text();
    return {
      kind: "text",
      name: file.name,
      text: text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n…(cut)` : text,
      sizeKb,
    };
  }
  return `${file.name}: attach an image or a text file.`;
}

/**
 * Ask AI: one assistant on every page. It answers from what the person can
 * see — this test case, this run, this project, or all their projects — and
 * proposes changes as cards they confirm. Threads are kept in this browser,
 * per person and project.
 */
export function AssistantPanel({
  userId,
  open,
  onOpenChange,
  selection,
  onSelectionChange,
  picking,
  onPickingChange,
}: {
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the person picked on the page to ask about. */
  selection: AssistantRef[];
  onSelectionChange: (selection: AssistantRef[]) => void;
  /** Picking boxes on the page with a click, as in WePlanner. */
  picking: boolean;
  onPickingChange: (picking: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const where = readPath(pathname);
  const scope = chatScope(userId, `assistant:${where.projectId ?? "all"}`);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [hydrated, setHydrated] = useState<string | null>(null);
  const [settings, setSettings] = useState<ChatSettings>(DEFAULT_SETTINGS);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Pending[]>([]);
  const [pending, setPending] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamLinks, setStreamLinks] = useState<Record<string, string>>({});
  const [streamPeople, setStreamPeople] = useState<Person[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [usage, setUsage] = useState({ turns: 0, tokens: 0 });
  const [connected, setConnected] = useState<boolean | null>(null);
  const [connecting, setConnecting] = useState<null | (() => void)>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  // Passwords made for new users: shown once, here, never saved or sent to the AI.
  const [passwords, setPasswords] = useState<Record<string, string>>({});

  const abortRef = useRef<AbortController | null>(null);
  const stoppedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Each project keeps its own thread; the dashboard has one across projects.
  useEffect(() => {
    setTurns(loadCurrent(scope));
    setSettings(loadSettings(userId));
    setHydrated(scope);
  }, [scope, userId]);
  useEffect(() => {
    if (hydrated === scope) saveCurrent(scope, turns);
  }, [hydrated, scope, turns]);

  const refreshConnection = useCallback(() => {
    api
      .get<ClaudeConnectionStatus>("/api/me/claude")
      .then((status) => setConnected(status.connected))
      .catch(() => setConnected(null));
  }, []);
  useEffect(() => {
    if (open) refreshConnection();
  }, [open, refreshConnection]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Whether this page has boxes to pick: only then is picking offered. Pages
  // change as they load or open a result, so it is watched while open.
  const [canPick, setCanPick] = useState(false);
  useEffect(() => {
    if (!open) return;
    const check = () => setCanPick(Boolean(document.querySelector("[data-ai-pick]")));
    check();
    const watcher = new MutationObserver(check);
    watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-ai-pick"] });
    return () => watcher.disconnect();
  }, [open, pathname]);

  // Something picked on the page: ready to type the question about it.
  useEffect(() => {
    if (selection.length) requestAnimationFrame(() => textareaRef.current?.focus());
  }, [selection]);

  // Beside the page on a wide screen, so what it talks about stays in view.
  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia("(min-width: 1024px)");
    const root = document.documentElement;
    const apply = () => {
      root.style.paddingRight = wide.matches ? "28rem" : "";
    };
    apply();
    wide.addEventListener("change", apply);
    return () => {
      wide.removeEventListener("change", apply);
      root.style.paddingRight = "";
    };
  }, [open]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, streamText, pending, open]);

  useEffect(() => {
    if (!pending) return;
    setElapsed(0);
    const started = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [pending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_COMPOSER_HEIGHT)}px`;
  }, [input, open]);

  function changeSettings(next: ChatSettings) {
    setSettings(next);
    saveSettings(userId, next);
  }

  async function run(before: ChatTurn[], payload: AssistantInput, shown: ChatTurn) {
    setTurns([...before, shown]);
    setPending(true);
    setStreamText("");
    setStreamLinks({});
    stoppedRef.current = false;
    const abort = new AbortController();
    abortRef.current = abort;

    let text = "";
    let links: Record<string, string> = {};
    let people: Person[] = [];
    let failure: string | null = null;
    try {
      const response = await fetch(withBasePath("/api/assistant"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 412) {
          // Not connected: take the question back, connect, then ask it.
          setTurns(before);
          setPending(false);
          setConnecting(() => () => {
            refreshConnection();
            void run(before, payload, shown);
          });
          return;
        }
        failure = body?.error ?? `Request failed with status ${response.status}`;
      } else {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let end: number;
          while ((end = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (!line) continue;
            let event: AssistantEvent;
            try {
              event = JSON.parse(line) as AssistantEvent;
            } catch {
              continue;
            }
            if (event.type === "links") {
              links = event.links;
              people = event.people ?? [];
              setStreamLinks(links);
              setStreamPeople(people);
            } else if (event.type === "text") {
              text += event.text;
              setStreamText(text);
            } else if (event.type === "usage") {
              setUsage((current) => ({
                turns: current.turns + 1,
                tokens: current.tokens + event.inputTokens + event.outputTokens,
              }));
            } else if (event.type === "error") {
              failure = event.message;
            }
          }
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) failure = error instanceof Error ? error.message : "Could not reach the server.";
    }

    const stopped = stoppedRef.current;
    if (abortRef.current === abort) abortRef.current = null;
    const reply: ChatTurn[] = [];
    if (text.trim()) {
      reply.push({ role: "assistant", text, links, ...(people.length ? { people } : {}), ...(stopped ? { interrupted: true } : {}) });
    }
    if (failure) reply.push({ role: "assistant", text: failure, error: true });
    setTurns([...before, shown, ...reply]);
    setStreamText("");
    setPending(false);
    // Changes are done at once unless the person asked to confirm them first.
    if (text.trim() && !stopped && !settings.askFirst) void runAll(before.length + 1, text, links, people);
  }

  /** The answer's changes, done one after another; each then reads as a line of what was done. */
  async function runAll(turnIndex: number, text: string, links: Record<string, string>, people: Person[]) {
    const todo = splitReply(text).flatMap((part) => (part.kind === "action" && runsAtOnce(part.action) ? [part] : []));
    if (!todo.length) return;
    let done = 0;
    for (const part of todo) {
      setBusyAction(`${turnIndex}:${part.index}`);
      try {
        const result = await runAction(part.action, where.projectId);
        if (result.password) setPasswords((current) => ({ ...current, [`${turnIndex}:${part.index}`]: result.password! }));
        settle(turnIndex, part.index, "done", summarise(part.action, links, people));
        done += 1;
      } catch (error) {
        settle(turnIndex, part.index, "failed", errorMessage(error));
      }
    }
    setBusyAction(null);
    if (done) {
      toast.success(`Done: ${done} change${done === 1 ? "" : "s"}`);
      router.refresh();
    }
  }

  function send(typedText = input) {
    if (pending) return;
    const typed = typedText.trim();
    if (!typed && attachments.length === 0 && selection.length === 0) return;
    const question =
      typed ||
      (selection.length
        ? "Why did this fail, and what should I do?"
        : attachments.length === 1
          ? "Look at the attached file."
          : "Look at the attached files.");
    const files = [...selection.map((ref) => ref.label), ...attachments.map((file) => file.name)];
    const payload: AssistantInput = {
      messages: [...toHistory(turns), { role: "user", content: question }],
      attachments: attachments.map(({ sizeKb: _size, ...file }) => file),
      refs: selection.length ? selection : undefined,
      page: { path: pathname, search: window.location.search.slice(1) || undefined },
      model: settings.model,
      effort: settings.effort,
      thinking: settings.thinking,
      askFirst: Boolean(settings.askFirst),
    };
    setInput("");
    setAttachments([]);
    onSelectionChange([]);
    void run(turns, payload, { role: "user", text: question, ...(files.length ? { files } : {}) });
  }

  function stop() {
    stoppedRef.current = true;
    abortRef.current?.abort();
  }

  async function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = "";
    const room = MAX_ATTACHMENTS - attachments.length;
    if (picked.length > room) toast.message(`At most ${MAX_ATTACHMENTS} files per question.`);
    const next: Pending[] = [];
    for (const file of picked.slice(0, room)) {
      const result = await toAttachment(file);
      if (typeof result === "string") toast.error(result);
      else next.push(result);
    }
    if (next.length) setAttachments((current) => [...current, ...next].slice(0, MAX_ATTACHMENTS));
  }

  function keepInHistory(rest: PastChat[]) {
    return turns.length ? [toPastChat(turns), ...rest] : rest;
  }

  function newChat() {
    if (pending) return;
    saveHistory(scope, keepInHistory(loadHistory(scope)));
    setTurns([]);
    setUsage({ turns: 0, tokens: 0 });
    setInput("");
    setAttachments([]);
  }

  function openChat(chat: PastChat) {
    if (pending) return;
    const rest = loadHistory(scope).filter((entry) => entry.id !== chat.id);
    saveHistory(scope, keepInHistory(rest));
    setTurns(chat.turns);
  }

  function deleteChat(id: string) {
    const rest = loadHistory(scope).filter((entry) => entry.id !== id);
    saveHistory(scope, rest);
    return rest;
  }

  function rewindTo(index: number) {
    const restored = turns[index];
    setTurns(turns.slice(0, index));
    if (restored) setInput(restored.text);
    textareaRef.current?.focus();
  }

  /** Mark what became of an action, so a reopened chat does not offer it again. */
  function settle(turnIndex: number, actionIndex: number, state: "done" | "dismissed" | "failed", note?: string) {
    setTurns((current) =>
      current.map((turn, index) =>
        index === turnIndex
          ? {
              ...turn,
              actions: { ...turn.actions, [actionIndex]: state },
              ...(note ? { actionNotes: { ...turn.actionNotes, [actionIndex]: note } } : {}),
            }
          : turn,
      ),
    );
  }

  async function confirm(
    turnIndex: number,
    actionIndex: number,
    action: AssistantAction,
    secret?: { password?: string },
  ) {
    const key = `${turnIndex}:${actionIndex}`;
    setBusyAction(key);
    try {
      const result = await runAction(action, where.projectId, secret);
      if (result.password) setPasswords((current) => ({ ...current, [key]: result.password! }));
      const turn = turns[turnIndex];
      settle(turnIndex, actionIndex, "done", summarise(action, turn?.links ?? {}, turn?.people ?? []));
      if (action.type !== "open") toast.success(result.done);
      if (result.path) router.push(result.path);
      else router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusyAction(null);
    }
  }

  const rewindTargets = turns
    .map((turn, index) => ({ turn, index }))
    .filter(({ turn }) => turn.role === "user")
    .map(({ turn, index }) => ({ index, text: turn.text }));

  const sees =
    where.section === "test-case"
      ? "this test case, its results and discussion · the project"
      : where.section === "run"
        ? "this run's failures · the project"
        : where.projectId
          ? "this project's test cases, requirements and runs"
          : where.section === "users"
            ? "the app's users · all your projects"
            : "all your projects";

  const iconButton =
    "rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40";

  const renderAnswer = (
    text: string,
    links: Record<string, string>,
    people: Person[],
    turnIndex: number | null,
    turn?: ChatTurn,
  ) => {
    const idByCode = new Map(Object.entries(links));
    return (
      <div className="space-y-2">
        {splitReply(text, turnIndex === null).map((part, index) =>
          part.kind === "text" ? (
            <ChatMarkdown key={index} text={part.text} idByCode={idByCode} onCode={(path) => router.push(path)} />
          ) : part.kind === "invalid" ? (
            <p key={index} className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
              {part.reason}. Ask again in other words.
            </p>
          ) : part.kind === "ask" ? (
            <AskQuestion
              key={index}
              question={part.question}
              options={part.options}
              // Only the latest answer's question can still be answered.
              active={turnIndex !== null && turnIndex === turns.length - 1 && !pending}
              onAnswer={(answer) => send(answer)}
              onType={() => textareaRef.current?.focus()}
            />
          ) : (
            <ActionCard
              key={index}
              action={part.action}
              links={links}
              people={people}
              state={turn?.actions?.[part.index] ?? null}
              note={turn?.actionNotes?.[part.index]}
              password={turnIndex === null ? undefined : passwords[`${turnIndex}:${part.index}`]}
              atOnce={!settings.askFirst && runsAtOnce(part.action)}
              busy={busyAction === `${turnIndex}:${part.index}`}
              disabled={turnIndex === null || busyAction !== null}
              onConfirm={(edited, secret) => turnIndex !== null && void confirm(turnIndex, part.index, edited, secret)}
              onDismiss={() => turnIndex !== null && settle(turnIndex, part.index, "dismissed")}
            />
          ),
        )}
      </div>
    );
  };

  const suggestions = SUGGESTIONS[where.section] ?? SUGGESTIONS.project!;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
        <SheetContent
          side="right"
          data-ai-panel
          className="flex w-full flex-col gap-0 p-0 sm:max-w-md [&>button:last-child]:hidden"
          // Non-modal: clicking the page must not close it.
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (pending) {
              event.preventDefault();
              stop();
            }
          }}
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b px-3">
            <SheetTitle className="flex items-center gap-1.5 text-sm font-medium">
              <Bot className="size-4 text-muted-foreground" /> Ask AI
            </SheetTitle>
            <SheetDescription className="sr-only">
              Ask about what you are looking at, or have the AI do things for you once you confirm.
            </SheetDescription>
            <div className="flex items-center gap-1">
              {canPick && (
              <button
                type="button"
                onClick={() => onPickingChange(!picking)}
                aria-pressed={picking}
                title={picking ? "Picking from the page is on — click a box to ask about it (Esc to stop)" : "Pick a box on the page to ask about"}
                className={cn(iconButton, picking && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary")}
              >
                <MousePointerClick className="size-4" />
              </button>
              )}
              <button type="button" onClick={newChat} disabled={pending} title="New chat" aria-label="New chat" className={iconButton}>
                <SquarePen className="size-4" />
              </button>
              <ChatHistoryMenu scope={scope} disabled={pending} onOpenChat={openChat} onDeleteChat={deleteChat} />
              <button type="button" onClick={() => onOpenChange(false)} title="Close" aria-label="Close" className={iconButton}>
                <X className="size-4" />
              </button>
            </div>
          </div>

          {turns.length === 0 && !pending && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-4 py-6">
              <div className="text-center">
                <Bot className="mx-auto mb-2 size-6 text-muted-foreground/70" />
                <p className="text-sm font-medium text-muted-foreground">How can I help?</p>
                <p className="mt-1 text-xs text-muted-foreground/70">
                  Ask about what you are looking at, or ask me to do something — a new test case, a result, a
                  user.{" "}
                  {settings.askFirst
                    ? "I show each change first; nothing changes until you confirm."
                    : "I do it straight away and list what changed."}
                </p>
                {picking && canPick && (
                  <p className="mt-2 flex items-center justify-center gap-1 text-xs text-primary">
                    <MousePointerClick className="size-3.5" /> Point at a box on the page and click it to ask about it.
                  </p>
                )}
              </div>
              <div className="flex w-full max-w-sm flex-col gap-1.5">
                {suggestions.map((text) => (
                  <button
                    key={text}
                    type="button"
                    onClick={() => {
                      // A complete one is asked at once; the AI asks what it needs.
                      if (!text.endsWith(" ")) return send(text);
                      setInput(text);
                      // One to finish: the cursor at its end.
                      requestAnimationFrame(() => {
                        const box = textareaRef.current;
                        box?.focus();
                        box?.setSelectionRange(text.length, text.length);
                      });
                    }}
                    className="rounded-lg border px-3 py-2 text-left text-xs text-foreground/80 transition-colors hover:bg-muted"
                  >
                    {/* One that ends open is to be finished: "Create a new QA user named …" */}
                    {text.endsWith(" ") ? `${text.trimEnd()} …` : text}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(turns.length > 0 || pending) && (
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
              <div className="flex flex-col gap-3 px-4 pb-3 pt-4">
                {turns.map((turn, index) =>
                  turn.role === "user" ? (
                    <div key={index} className="max-w-[85%] self-end">
                      <p className="whitespace-pre-wrap rounded-2xl bg-muted px-3.5 py-2 text-sm">{turn.text}</p>
                      {turn.files?.length ? (
                        <p className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
                          <Paperclip className="size-3" /> {turn.files.join(", ")}
                        </p>
                      ) : null}
                    </div>
                  ) : turn.error ? (
                    <p key={index} className="whitespace-pre-wrap text-sm text-destructive">
                      {turn.text}
                    </p>
                  ) : (
                    <div key={index} className={cn(turn.interrupted && "opacity-70")}>
                      {renderAnswer(turn.text, turn.links ?? {}, turn.people ?? [], index, turn)}
                    </div>
                  ),
                )}
                {pending &&
                  (streamText ? (
                    renderAnswer(streamText, streamLinks, streamPeople, null)
                  ) : (
                    <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                      <Loader2 className="size-3.5 animate-spin" />
                      Thinking… <span className="text-xs">esc to interrupt · {elapsed}s</span>
                    </p>
                  ))}
              </div>
            </div>
          )}

          <div className="mt-auto shrink-0 px-4 pb-3 pt-2">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
              <Eye className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 truncate" title={sees}>
                Claude sees: {sees}
              </span>
              <label
                className="flex shrink-0 cursor-pointer items-center gap-1"
                title="On: each change shows as a card to check and confirm. Off: changes are done at once and listed."
              >
                <input
                  type="checkbox"
                  checked={Boolean(settings.askFirst)}
                  onChange={(event) => changeSettings({ ...settings, askFirst: event.target.checked })}
                  className="size-3 accent-primary"
                />
                Confirm changes first
              </label>
            </div>
            {connected === false && (
              <button
                type="button"
                onClick={() => setConnecting(() => refreshConnection)}
                className="mb-2 w-full rounded-lg border border-dashed px-3 py-2 text-left text-xs text-muted-foreground hover:bg-muted"
              >
                Connect your Claude subscription to use Ask AI.
              </button>
            )}
            <div className="rounded-xl border bg-background p-2.5 shadow-sm">
              {(attachments.length > 0 || selection.length > 0) && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {selection.map((ref) => (
                    <span
                      key={ref.label}
                      className="flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-2 py-1 text-[11px]"
                    >
                      <MousePointerClick className="size-3 shrink-0" />
                      <span className="max-w-[14rem] truncate">{ref.label}</span>
                      <button
                        type="button"
                        onClick={() => onSelectionChange(selection.filter((item) => item.label !== ref.label))}
                        aria-label={`Remove ${ref.label}`}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  {attachments.map((file, index) => (
                    <span
                      key={`${file.name}-${index}`}
                      className="flex items-center gap-1.5 rounded-md border bg-muted/60 px-2 py-1 text-[11px]"
                    >
                      <Paperclip className="size-3 shrink-0" />
                      <span className="max-w-[12rem] truncate font-mono">{file.name}</span>
                      <button
                        type="button"
                        onClick={() => setAttachments((current) => current.filter((_, at) => at !== index))}
                        aria-label={`Remove ${file.name}`}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <label className="sr-only" htmlFor="assistant-input">
                Ask AI
              </label>
              <textarea
                id="assistant-input"
                ref={textareaRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    send();
                  }
                }}
                rows={1}
                placeholder={selection.length ? "Ask about what you picked — or tell it what to change…" : "Ask, or tell it what to do…"}
                disabled={pending}
                className="w-full resize-none bg-transparent px-1 pt-0.5 text-sm outline-none placeholder:text-muted-foreground disabled:opacity-60"
              />
              <div className="mt-1.5 flex items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/gif,image/webp,text/*,.md,.csv,.tsv,.json,.log,.xml,.html,.yaml,.yml"
                  className="hidden"
                  onChange={(event) => void addFiles(event)}
                  aria-hidden
                  tabIndex={-1}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={pending || attachments.length >= MAX_ATTACHMENTS}
                  title="Attach images or text files"
                  aria-label="Attach files"
                  className={iconButton}
                >
                  <Plus className="size-4" />
                </button>
                <ChatMenu
                  settings={settings}
                  onSettingsChange={changeSettings}
                  onAttach={() => fileInputRef.current?.click()}
                  attachDisabled={pending || attachments.length >= MAX_ATTACHMENTS}
                  docs={[]}
                  onMention={() => {}}
                  onClear={newChat}
                  clearDisabled={pending || turns.length === 0}
                  rewindTargets={pending ? [] : rewindTargets}
                  onRewind={rewindTo}
                  usage={usage}
                  connected={connected}
                  onSubscription={() => setConnecting(() => refreshConnection)}
                />
                <div className="ml-auto">
                  {pending ? (
                    <button type="button" onClick={stop} title="Stop the reply" aria-label="Stop the reply" className="rounded-md bg-foreground p-1 text-background">
                      <CircleStop className="size-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => send()}
                      disabled={!input.trim() && attachments.length === 0 && selection.length === 0}
                      aria-label="Send"
                      className="rounded-md bg-foreground p-1 text-background disabled:opacity-30"
                    >
                      <ArrowUp className="size-4" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </SheetContent>
      </Sheet>
      <ClaudeConnectionDialog
        open={connecting !== null}
        onOpenChange={(next) => !next && setConnecting(null)}
        onConnected={() => {
          const after = connecting;
          setConnecting(null);
          after?.();
        }}
      />
    </>
  );
}

/**
 * A change the AI proposes: every field shown and editable, done only on
 * Confirm. A new user's password is typed here and never reaches the AI.
 */
function ActionCard({
  action,
  links,
  people,
  state,
  note,
  password: madePassword,
  atOnce,
  busy,
  disabled,
  onConfirm,
  onDismiss,
}: {
  action: AssistantAction;
  links: Record<string, string>;
  people: Person[];
  state: "done" | "dismissed" | "failed" | null;
  /** What was done, or why it failed. */
  note?: string;
  /** A new user's password made by the app, to show once. */
  password?: string;
  /** Done at once, without a card to confirm. */
  atOnce: boolean;
  busy: boolean;
  disabled: boolean;
  onConfirm: (edited: AssistantAction, secret?: { password?: string }) => void;
  onDismiss: () => void;
}) {
  const [draft, setDraft] = useState<AssistantAction>(action);
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const card = describe(draft, links, people);
  const settled = state === "done" || state === "dismissed";

  // Done: a line of what changed, not a form.
  if (state === "done" && draft.type !== "open") {
    return (
      <div className="space-y-1.5 rounded-md bg-status-passed/5 px-2.5 py-1.5 text-xs">
        <p className="flex items-start gap-1.5">
          <Check className="mt-0.5 size-3.5 shrink-0 text-status-passed" />
          <span>{note ?? card.title}</span>
        </p>
        {madePassword && <MadePassword password={madePassword} />}
      </div>
    );
  }
  // Being done, or about to be.
  if (atOnce && state === null) {
    return (
      <p className="flex items-center gap-1.5 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
        <Loader2 className={cn("size-3.5 shrink-0", busy && "animate-spin")} />
        {busy ? "Doing" : "Will do"}: {card.title}
      </p>
    );
  }

  if (draft.type === "open") {
    return (
      <button
        type="button"
        disabled={disabled && !state}
        onClick={() => onConfirm(draft)}
        className="flex w-full items-center gap-2 rounded-lg border bg-background px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-60"
      >
        <ExternalLink className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{card.title}</span>
      </button>
    );
  }

  function confirmIt() {
    const checked = assistantActionSchema.safeParse(draft);
    const missing = card.fields.find(
      (field) => "required" in field && field.required && field.kind !== "password" && !String(getField(draft, field.key) ?? "").trim(),
    );
    if (missing) return setProblem(`${missing.label} is needed.`);
    if (draft.type === "create_user" && password && password.length < 8) {
      return setProblem("The password needs at least 8 characters, or leave it empty to have one made.");
    }
    if (!checked.success) return setProblem(checked.error.issues[0]?.message ?? "Check the fields.");
    setProblem(null);
    onConfirm(checked.data, draft.type === "create_user" ? { password } : undefined);
  }

  const input =
    "w-full rounded-md border bg-background px-2 py-1 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-70";

  const renderField = (field: Field) => {
    const value = getField(draft, field.key);
    const set = (next: unknown) => setDraft((current) => setField(current, field.key, next));
    switch (field.kind) {
      case "people":
        return <dd className="text-xs">{shownValue(value, people) || "—"}</dd>;
      case "requirements":
        return <dd className="text-xs">{requirementCodes(value, links) || "—"}</dd>;
      case "password":
        return (
          <input
            type="password"
            autoComplete="new-password"
            value={password}
            disabled={settled}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Leave empty to have one made"
            className={input}
          />
        );
      case "select":
        return (
          <select
            value={value === undefined || value === null ? "" : String(value)}
            disabled={settled}
            onChange={(event) =>
              set(field.key.endsWith("isActive") ? event.target.value === "true" : event.target.value || undefined)
            }
            className={input}
          >
            {!field.required && <option value="">—</option>}
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        );
      case "text":
        return (
          <input
            value={String(value ?? "")}
            disabled={settled}
            onChange={(event) => set(event.target.value)}
            className={input}
          />
        );
      default:
        return (
          <textarea
            value={String(value ?? "")}
            disabled={settled}
            onChange={(event) => set(event.target.value)}
            rows={field.kind === "code" ? 10 : Math.min(8, Math.max(2, String(value ?? "").split("\n").length))}
            className={cn(input, "resize-y", field.kind === "code" && "font-mono text-[11px] leading-relaxed")}
          />
        );
    }
  };

  return (
    <div className={cn("overflow-hidden rounded-lg border bg-background", state === "dismissed" && "opacity-60")}>
      <div className="border-b bg-muted/40 px-3 py-2 text-sm font-medium">{card.title}</div>
      {card.fields.length > 0 && (
        <dl className="max-h-96 space-y-2 overflow-y-auto px-3 py-2 text-xs">
          {card.fields.map((field) => (
            <div key={field.key} className="space-y-1">
              <dt className="text-muted-foreground">{field.label}</dt>
              {renderField(field)}
            </div>
          ))}
        </dl>
      )}
      {(problem ?? (state === "failed" ? `Not done: ${note ?? "it failed"}` : null)) && (
        <p className="px-3 pb-2 text-xs text-destructive">{problem ?? `Not done: ${note ?? "it failed"}`}</p>
      )}
      <div className="flex items-center gap-2 border-t px-3 py-2">
        {state === "done" ? (
          <span className="flex items-center gap-1 text-xs text-status-passed">
            <Check className="size-3.5" /> Done
          </span>
        ) : state === "dismissed" ? (
          <span className="text-xs text-muted-foreground">Dismissed</span>
        ) : (
          <>
            <Button size="sm" disabled={disabled} onClick={confirmIt}>
              {busy && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
              {state === "failed" ? "Try again" : card.confirm}
            </Button>
            <Button size="sm" variant="ghost" disabled={disabled} onClick={onDismiss}>
              Dismiss
            </Button>
            <span className="ml-auto text-[11px] text-muted-foreground">Edit anything first; nothing changes until you confirm</span>
          </>
        )}
      </div>
    </div>
  );
}

/** The AI asking before it acts: the question, and answers to click when there are few. */
function AskQuestion({
  question,
  options,
  active,
  onAnswer,
  onType,
}: {
  question: string;
  options: string[];
  active: boolean;
  onAnswer: (answer: string) => void;
  onType: () => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2.5">
      <p className="text-sm font-medium">{question}</p>
      {options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              disabled={!active}
              onClick={() => onAnswer(option)}
              className="rounded-full border bg-background px-3 py-1 text-xs font-medium hover:border-primary/50 hover:bg-primary/10 disabled:cursor-default disabled:opacity-50 disabled:hover:bg-background"
            >
              {option}
            </button>
          ))}
        </div>
      ) : (
        active && (
          <button type="button" onClick={onType} className="text-xs text-primary underline-offset-2 hover:underline">
            Type your answer below
          </button>
        )
      )}
    </div>
  );
}

/** A new user's password, made by the app: shown once, to copy and pass on. */
function MadePassword({ password }: { password: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="ml-5 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Temporary password:</span>
        <code className="rounded bg-background px-1.5 py-0.5 font-mono">{shown ? password : "••••••••••••"}</code>
        <button type="button" onClick={() => setShown(!shown)} className="text-primary underline-offset-2 hover:underline">
          {shown ? "Hide" : "Show"}
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(password).then(() => toast.success("Password copied"));
          }}
          className="text-primary underline-offset-2 hover:underline"
        >
          Copy
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Shown only now, never to the AI. Give it to them; you can set a new one on the Users page.
      </p>
    </div>
  );
}

