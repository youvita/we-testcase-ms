import { prisma } from "@/lib/prisma";
import { badRequest, HttpError } from "@/lib/api";
import { AiError, askClaude, isAiConfigured } from "@/lib/claude";
import { open, seal } from "@/lib/secret-box";
import type { ClaudeConnectionStatus, ClaudeSignInStart } from "@wetestcase/dto";
import { normalizeToken } from "@/utils/claude-token";

/**
 * People's Claude subscriptions.
 *
 * Only subscription tokens are accepted — `claude setup-token` prints them,
 * and they start `sk-ant-oat`. An API key (`sk-ant-api…`) is refused here, as
 * the bridge also refuses it: AI runs on each person's own plan.
 */

const TOKEN_PREFIX = "sk-ant-oat";

export async function getConnectionStatus(
  userId: string,
): Promise<ClaudeConnectionStatus> {
  const row = await prisma.claudeConnection.findUnique({
    where: { userId },
    select: { tokenHint: true, updatedAt: true },
  });
  return {
    aiConfigured: isAiConfigured(),
    connected: Boolean(row),
    tokenHint: row?.tokenHint ?? null,
    connectedAt: row?.updatedAt.toISOString() ?? null,
  };
}

/**
 * Check the token with one tiny call, then store it.
 *
 * Checked first so a typo or a revoked token is reported here, while the
 * person is looking at the dialog, rather than minutes later as a failed job.
 */
export async function connectClaude(userId: string, rawToken: string) {
  const token = normalizeToken(rawToken);
  if (token.startsWith("sk-ant-api")) {
    throw badRequest(
      "That is an API key. Paste the subscription token from `claude setup-token` instead.",
    );
  }
  if (!token.startsWith(TOKEN_PREFIX)) {
    throw badRequest(
      "That does not look like a subscription token — it should start with sk-ant-oat.",
    );
  }

  try {
    await askClaude({
      token,
      model: "haiku",
      maxTokens: 16,
      system: "Reply with the single word OK.",
      prompt: "OK?",
    });
  } catch (error) {
    throw badRequest(
      error instanceof AiError
        ? error.message
        : "Could not check the token with Claude.",
    );
  }

  const data = { tokenEncrypted: seal(token), tokenHint: token.slice(-4) };
  await prisma.claudeConnection.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
  return getConnectionStatus(userId);
}

export async function disconnectClaude(userId: string) {
  await prisma.claudeConnection.deleteMany({ where: { userId } });
  return getConnectionStatus(userId);
}

/**
 * The token to run a person's AI work on.
 *
 * 412 rather than 400: nothing is wrong with the request, the person has a
 * step to take first, and the UI uses the status to offer the connect dialog.
 */
export async function requireClaudeToken(userId: string): Promise<string> {
  if (!isAiConfigured()) {
    throw new HttpError(503, "AI is not set up on this server (CLAUDE_BRIDGE_URL).");
  }
  const row = await prisma.claudeConnection.findUnique({
    where: { userId },
    select: { tokenEncrypted: true },
  });
  const token = row ? open(row.tokenEncrypted) : null;
  if (!token) {
    throw new HttpError(
      412,
      "Connect your Claude subscription first (account menu → Claude subscription).",
    );
  }
  return token;
}

/*
 * Connecting from the browser, with nothing to install: the bridge runs
 * `claude setup-token` on the server, the person approves on Claude's own
 * page and pastes back the code it shows, and the bridge returns the token.
 * The token comes here, never to the browser: it is checked and stored like
 * a pasted one.
 *
 * Each attempt belongs to the person who started it, for the ten minutes the
 * bridge keeps it. Kept in memory: an attempt lost to a restart is lost on
 * the bridge's side as well, and starting again is the remedy for both.
 */

const SIGN_IN_TTL_MS = 10 * 60_000;
const signIns: Map<string, { userId: string; expiresAt: number }> =
  ((globalThis as { __wtcClaudeSignIns?: Map<string, { userId: string; expiresAt: number }> }).__wtcClaudeSignIns ??=
    new Map());

/**
 * 409: this bridge cannot sign anyone in (an older one without /sign-in, or
 * no Claude Code on the server). The dialog then shows the terminal steps.
 */
const signInUnavailable = () =>
  new HttpError(409, "This server cannot sign you in from the browser. Use a terminal instead.");

async function callBridge<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
  const base = process.env.CLAUDE_BRIDGE_URL?.trim().replace(/\/$/, "");
  if (!base) throw new HttpError(503, "AI is not set up on this server (CLAUDE_BRIDGE_URL).");
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new HttpError(502, "Could not reach Claude Code on the server. Try again.");
  }
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (response.status === 404 && path === "/sign-in/start") throw signInUnavailable();
  if (response.status === 503) throw signInUnavailable();
  if (!response.ok) {
    // The bridge's sentence is written for the person signing in.
    throw new HttpError(
      response.status >= 500 ? 502 : response.status,
      payload.error ?? "Signing in to Claude failed. Start again.",
    );
  }
  return payload;
}

/** Starts a sign-in: the link to Claude's page, and the attempt to finish later. */
export async function startClaudeSignIn(userId: string): Promise<ClaudeSignInStart> {
  if (!isAiConfigured()) throw new HttpError(503, "AI is not set up on this server (CLAUDE_BRIDGE_URL).");
  const now = Date.now();
  for (const [id, attempt] of signIns) if (attempt.expiresAt < now) signIns.delete(id);

  const started = await callBridge<ClaudeSignInStart>("/sign-in/start", {}, 45_000);
  if (!started.id || !started.url?.startsWith("https://")) {
    throw new HttpError(502, "Claude Code did not give a sign-in link. Try again.");
  }
  signIns.set(started.id, { userId, expiresAt: now + SIGN_IN_TTL_MS });
  return { id: started.id, url: started.url, expiresInSeconds: started.expiresInSeconds ?? SIGN_IN_TTL_MS / 1000 };
}

/**
 * Finishes it: the code goes to the waiting `claude setup-token`, and the
 * token it prints is checked and stored, as a pasted one is. Any answer uses
 * the attempt up — a new code needs a new sign-in.
 */
export async function finishClaudeSignIn(
  userId: string,
  input: { id: string; code: string },
): Promise<ClaudeConnectionStatus> {
  const attempt = signIns.get(input.id);
  if (!attempt || attempt.userId !== userId || attempt.expiresAt < Date.now()) {
    throw new HttpError(410, "That sign-in has expired. Start again.");
  }
  signIns.delete(input.id);
  const { token } = await callBridge<{ token?: string }>(
    "/sign-in/finish",
    { id: input.id, code: input.code.trim() },
    90_000,
  );
  if (!token) throw new HttpError(502, "Claude did not give a token. Start again.");
  return connectClaude(userId, token);
}
