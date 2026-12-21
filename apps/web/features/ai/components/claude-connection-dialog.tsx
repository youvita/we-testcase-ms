"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Check, CheckCircle2, Copy, ExternalLink, Loader2, PlugZap, Unplug } from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Input } from "@/components/ui/input";
import type { ClaudeConnectionStatus, ClaudeSignInStart } from "@wetestcase/dto";
import { api, ApiError, errorMessage } from "@/utils/api-client";
import { normalizeToken } from "@/utils/claude-token";
import { formatDate } from "@/utils/format";

type Platform = "mac" | "windows";

function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "mac";
  return /windows/i.test(navigator.userAgent) ? "windows" : "mac";
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border bg-muted px-1 py-0.5 font-sans text-[11px] font-medium text-foreground">
      {children}
    </kbd>
  );
}

/**
 * Per system: how to open the terminal, and one command that works whether or
 * not Claude Code is already there. It installs only when `claude` is missing
 * (the official installers), then starts the sign-in. The installer's folder
 * is put first on PATH for that one run, because the terminal that ran the
 * installer has not picked up the new PATH yet — and an install from
 * Homebrew, npm or WinGet is still found behind it. Same as WePlanner's.
 */
const PLATFORM_STEPS: Record<Platform, { label: string; openTerminal: ReactNode; enter: string; command: string }> = {
  mac: {
    label: "Mac",
    openTerminal: (
      <>
        Press <Kbd>⌘ Command</Kbd> + <Kbd>Space</Kbd>, type <strong className="text-foreground">Terminal</strong>,
        and press <Kbd>Return</Kbd>.
      </>
    ),
    enter: "Return",
    command:
      'command -v claude >/dev/null || curl -fsSL https://claude.ai/install.sh | bash; PATH="$HOME/.local/bin:$PATH" claude setup-token',
  },
  windows: {
    label: "Windows",
    openTerminal: (
      <>
        Press the <Kbd>Windows</Kbd> key, type <strong className="text-foreground">PowerShell</strong>, and press{" "}
        <Kbd>Enter</Kbd>.
      </>
    ),
    enter: "Enter",
    command:
      'if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { irm https://claude.ai/install.ps1 | iex }; $env:Path = "$env:USERPROFILE\\.local\\bin;$env:Path"; claude setup-token',
  },
};

/** A command with a Copy button — the one thing on this dialog that must be exact. */
function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/60 px-3 py-2">
      <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-relaxed text-foreground">{command}</code>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        aria-label="Copy command"
      >
        {copied ? <Check className="size-3.5 text-status-passed" /> : <Copy className="size-3.5" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/**
 * Connect, replace or disconnect the person's own Claude subscription.
 *
 * AI features run on it and nothing else, so this is where anyone lands when
 * an AI action answers "connect your subscription first".
 *
 * Two ways in, both ending in the same stored token (as WePlanner's):
 * - **From the browser**, first: the server's Claude Code runs
 *   `claude setup-token` and hands over its sign-in link; the person approves
 *   on Claude's own page and pastes back the code it shows. Nothing to
 *   install, and the token never reaches the browser. Where the server
 *   cannot (409), the dialog falls back to the terminal.
 * - **From a terminal** on their own machine, step by step, pasting the token.
 */
export function ClaudeConnectionDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful connect — e.g. to retry the action that needed it. */
  onConnected?: () => void;
}) {
  const [status, setStatus] = useState<ClaudeConnectionStatus | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [platform, setPlatform] = useState<Platform>("mac");
  // After mount, so the server render and the first client render agree.
  useEffect(() => setPlatform(detectPlatform()), []);
  // The browser sign-in, tried first; the terminal when the server cannot.
  const [mode, setMode] = useState<"browser" | "terminal">("browser");
  const [browserUnavailable, setBrowserUnavailable] = useState(false);
  const [attempt, setAttempt] = useState<ClaudeSignInStart | null>(null);
  const [code, setCode] = useState("");
  const [signInError, setSignInError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setToken("");
    setStatus(null);
    setAttempt(null);
    setCode("");
    setSignInError(null);
    if (!browserUnavailable) setMode("browser");
    api
      .get<ClaudeConnectionStatus>("/api/me/claude")
      .then(setStatus)
      .catch((error) => toast.error(errorMessage(error)));
  }, [open]);

  async function handleConnect() {
    setBusy(true);
    try {
      setStatus(
        await api.post<ClaudeConnectionStatus>("/api/me/claude", { token }),
      );
      setToken("");
      toast.success("Claude subscription connected");
      onConnected?.();
      onOpenChange(false);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function startSignIn() {
    setSignInError(null);
    setBusy(true);
    // Opened inside the click, before the link exists: a window opened after
    // the request returns is no longer the click's, and popup blockers stop it.
    const popup = window.open("", "_blank");
    try {
      const started = await api.post<ClaudeSignInStart>("/api/me/claude/sign-in/start");
      if (popup) popup.location.href = started.url;
      setAttempt(started);
    } catch (error) {
      popup?.close();
      if (error instanceof ApiError && error.status === 409) {
        setBrowserUnavailable(true);
        setMode("terminal");
      } else {
        setSignInError(errorMessage(error));
      }
    } finally {
      setBusy(false);
    }
  }

  async function finishSignIn() {
    if (!attempt || !code.trim()) return;
    setSignInError(null);
    setBusy(true);
    try {
      setStatus(
        await api.post<ClaudeConnectionStatus>("/api/me/claude/sign-in/finish", {
          id: attempt.id,
          code: code.trim(),
        }),
      );
      setAttempt(null);
      setCode("");
      toast.success("Claude subscription connected");
      onConnected?.();
      onOpenChange(false);
    } catch (error) {
      setSignInError(errorMessage(error));
      // Any answer uses the attempt up: a new code needs a new sign-in.
      setAttempt(null);
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setBusy(true);
    try {
      setStatus(await api.delete<ClaudeConnectionStatus>("/api/me/claude"));
      toast.success("Claude subscription disconnected");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {status?.connected ? "Claude subscription" : "Connect your Claude subscription"}
          </DialogTitle>
          <DialogDescription>
            AI features run on your own Claude Pro or Max plan. The token is
            stored encrypted on this server and used only for your own requests.
          </DialogDescription>
        </DialogHeader>

        {!status ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : !status.aiConfigured ? (
          <Alert>
            <AlertDescription>
              AI is not set up on this server yet. An admin needs to start the
              Claude bridge and set <code>CLAUDE_BRIDGE_URL</code>.
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-4">
            {status.connected && (
              <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="size-4 text-status-passed" />
                  Connected
                  {status.connectedAt && (
                    <span className="text-muted-foreground">
                      since {formatDate(status.connectedAt)}
                    </span>
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                >
                  <Unplug className="mr-2 size-4" />
                  Disconnect
                </Button>
              </div>
            )}

            {mode === "browser" ? (
              <div className="space-y-3">
                <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm text-muted-foreground">
                  <li>
                    <div className="flex flex-col items-start gap-2">
                      <span>Sign in to Claude with your Pro or Max account and approve.</span>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          // The same sign-in again: a new one would make the
                          // code from the first window useless.
                          if (attempt) window.open(attempt.url, "_blank");
                          else void startSignIn();
                        }}
                      >
                        {busy && !attempt ? (
                          <Loader2 className="mr-2 size-4 animate-spin" />
                        ) : (
                          <ExternalLink className="mr-2 size-4" />
                        )}
                        {attempt ? "Open the sign-in again" : "Sign in with Claude"}
                      </Button>
                      {attempt && (
                        <a
                          href={attempt.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs underline underline-offset-2 hover:text-foreground"
                        >
                          No window opened? Open Claude&apos;s sign-in page
                        </a>
                      )}
                    </div>
                  </li>
                  <li>
                    <div className="flex flex-col gap-2">
                      <span>Claude shows a code at the end. Paste it here.</span>
                      <Input
                        type="text"
                        // Masked with CSS, not type="password": password
                        // managers ignore autoComplete="off" on a password field.
                        style={{ WebkitTextSecurity: "disc" } as CSSProperties}
                        data-1p-ignore
                        data-lpignore="true"
                        data-form-type="other"
                        autoComplete="off"
                        spellCheck={false}
                        aria-label="Code from Claude"
                        placeholder={attempt ? "Paste the code from Claude" : "Sign in first"}
                        disabled={!attempt}
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !busy) void finishSignIn();
                        }}
                      />
                    </div>
                  </li>
                </ol>
                {signInError && <p className="text-xs text-destructive">{signInError}</p>}
                <button
                  type="button"
                  onClick={() => {
                    setMode("terminal");
                    setSignInError(null);
                  }}
                  className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  Use a terminal instead
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {browserUnavailable ? (
                  <p className="rounded-md border bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                    This server cannot sign you in from the browser, so use a
                    terminal on your own computer.
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={() => setMode("browser")}
                    className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >
                    ← Sign in through the browser instead
                  </button>
                )}
                {/* Detected, but switchable: someone may be reading this on one
                    machine and setting up on another. */}
                <div className="inline-flex w-fit rounded-lg border bg-muted/50 p-0.5">
                  {(Object.keys(PLATFORM_STEPS) as Platform[]).map((entry) => (
                    <button
                      key={entry}
                      type="button"
                      onClick={() => setPlatform(entry)}
                      aria-pressed={platform === entry}
                      className={
                        platform === entry
                          ? "rounded-md bg-background px-3 py-1 text-xs font-medium text-foreground shadow-sm"
                          : "rounded-md px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                      }
                    >
                      {PLATFORM_STEPS[entry].label}
                    </button>
                  ))}
                </div>

                <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm text-muted-foreground">
                  <li>{PLATFORM_STEPS[platform].openTerminal}</li>
                  {/* Not `flex` on the <li> itself: that drops its list number. */}
                  <li>
                    <div className="flex flex-col gap-1.5">
                      <span>
                        Copy this, paste it into the window that opened, and press{" "}
                        <Kbd>{PLATFORM_STEPS[platform].enter}</Kbd>. It installs Claude
                        Code if you don&apos;t have it yet.
                      </span>
                      <CopyCommand command={PLATFORM_STEPS[platform].command} />
                    </div>
                  </li>
                  <li>
                    Your browser opens Claude&apos;s sign-in page. Sign in with your
                    Claude Pro or Max account and approve.
                  </li>
                  <li>
                    Back in the terminal, copy everything it printed and paste it
                    below — the token is picked out automatically.
                  </li>
                </ol>

                <div className="space-y-2">
                  <Label htmlFor="claude-token">
                    {status.connected ? "Replace with a new token" : "Token"}
                  </Label>
                  <PasswordInput
                    id="claude-token"
                    autoComplete="off"
                    placeholder="Paste the token (sk-ant-oat01-…) here"
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    onPaste={(event) => {
                      // Cleaned here, while the pasted text still has its line
                      // breaks: a one-line field drops them on its own, and a
                      // token wrapped in a terminal would come out with spaces
                      // in the middle and the surrounding text attached.
                      const pasted = event.clipboardData.getData("text");
                      if (!pasted.includes("sk-ant-")) return;
                      event.preventDefault();
                      setToken(normalizeToken(pasted));
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !busy && token.trim().length >= 20) void handleConnect();
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    Pasting the whole terminal output is fine — wrapped lines and
                    the text around the token are removed for you. Never shown
                    again. API keys are not accepted.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {status?.aiConfigured && mode === "browser" && (
            <Button disabled={busy || !attempt || !code.trim()} onClick={() => void finishSignIn()}>
              {busy && attempt ? <Loader2 className="mr-2 size-4 animate-spin" /> : <PlugZap className="mr-2 size-4" />}
              {busy && attempt ? "Connecting…" : "Complete connection"}
            </Button>
          )}
          {status?.aiConfigured && mode === "terminal" && (
            <Button
              disabled={busy || token.trim().length < 20}
              onClick={() => void handleConnect()}
            >
              {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : <PlugZap className="mr-2 size-4" />}
              {busy ? "Checking…" : "Verify & save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
