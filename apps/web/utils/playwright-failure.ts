/**
 * A Playwright failure, said the way a tester would write it in "Actual
 * result" — no stack, no code frame — and where in the case it happened.
 *
 * No AI: Playwright's own assertion messages have a fixed shape (Expected /
 * Received / Locator / "waiting for …"), and that is all this reads. What it
 * does not recognise falls back to the error's first line.
 *
 * Where it happened comes from the script that ran: the AI marks each step
 * with a `// Step N: …` comment, and "Sign in first" puts the sign-in case's
 * script above the case's own (`// ---- TC-… ----` separates them). A failure
 * before Step 1 — signing in, opening the start page — means the case never
 * got to its steps: it is blocked, not failed.
 */

export type FailureSummary = {
  /** The plain sentence for "Actual result". */
  actualResult: string;
  /** Failed before the case's first step: the case is blocked, not failed. */
  beforeSteps: boolean;
};

/** One failure, placed: the step it is in, when the script marks steps. */
type PlacedFailure = FailureSummary & { step?: { number: number; title: string }; plain: string };

const STEP = /^\s*\/\/\s*Step\s+(\d+)\s*[:.)-]?\s*(.*)$/i;
const CASE_SEPARATOR = /^\/\/ ---- (?!Sign in first)[^\n]* ----$/;

/** Roles as a tester names them. */
const ROLE_NAMES: Record<string, string> = {
  button: "button",
  link: "link",
  textbox: "field",
  searchbox: "search field",
  combobox: "dropdown",
  listbox: "list",
  option: "option",
  checkbox: "checkbox",
  radio: "option",
  heading: "heading",
  dialog: "dialog",
  alert: "message",
  tab: "tab",
  menuitem: "menu item",
  row: "row",
  cell: "cell",
  img: "image",
};

const quoted = (text: string) => `“${text}”`;

/**
 * A text pattern as a tester would read it: /^\s*\d+\s+Customers\s*$/ →
 * “N Customers”. Patterns too clever to read stay as written.
 */
function readablePattern(pattern: string): string {
  const plainText = pattern
    .replace(/^\^|\$$/g, "")
    .replace(/\\s\*/g, "")
    .replace(/\\s\+/g, " ")
    .replace(/\\d\+|\\d/g, "N")
    .replace(/\\(.)/g, "$1")
    .trim();
  // Plain alternatives: /email|username/ → “email” or “username”.
  if (/^[\w .,'-]+(\|[\w .,'-]+)+$/.test(plainText)) {
    return plainText
      .split("|")
      .map((word) => quoted(word.trim()))
      .join(" or ");
  }
  return /[[\](){}|?*+]/.test(plainText) ? `/${pattern}/` : quoted(plainText);
}

/** `getByRole('button', { name: 'Save' })` → the “Save” button. */
export function describeLocator(source: string): string | null {
  const str = `(['"\`])((?:\\\\.|(?!\\1).)*)\\1`;
  const text = (pattern: string) => source.match(new RegExp(pattern))?.[2];

  const role = source.match(
    /getByRole\(\s*(['"`])(\w+)\1(?:\s*,\s*\{[^}]*?name\s*:\s*(['"`])((?:\\.|(?!\3).)*)\3)?/,
  );
  if (role) {
    const kind = ROLE_NAMES[role[2]!] ?? role[2]!;
    if (role[4]) return `the ${quoted(role[4])} ${kind}`;
    // A name given as a pattern: { name: /search customer/i }.
    const pattern = source.match(/getByRole\(\s*(['"`])\w+\1\s*,\s*\{[^}]*?name\s*:\s*\/((?:\\.|[^/])+)\/[a-z]*/)?.[2];
    return pattern ? `the ${readablePattern(pattern)} ${kind}` : `the ${kind}`;
  }
  const label = text(`getByLabel\\(\\s*${str}`);
  if (label) return `the ${quoted(label)} field`;
  const labelPattern = source.match(/getByLabel\(\s*\/((?:\\.|[^/])+)\/[a-z]*/)?.[1];
  if (labelPattern) return `the ${readablePattern(labelPattern)} field`;
  const placeholder = text(`getByPlaceholder\\(\\s*${str}`);
  if (placeholder) return `the field ${quoted(placeholder)}`;
  const shown = text(`getByText\\(\\s*${str}`);
  if (shown) return `the text ${quoted(shown)}`;
  const shownPattern = source.match(/getByText\(\s*\/((?:\\.|[^/])+)\/[a-z]*/)?.[1];
  if (shownPattern) return `the text ${readablePattern(shownPattern)}`;
  const title = text(`getByTitle\\(\\s*${str}`);
  if (title) return `the element titled ${quoted(title)}`;
  const testId = text(`getByTestId\\(\\s*${str}`);
  if (testId) return `the element ${quoted(testId)}`;
  const css = text(`locator\\(\\s*${str}`);
  if (css) return `the element ${quoted(css)}`;
  return null;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A value as Playwright printed it, without its quotes, and not too long to read. */
const unquote = (text: string) => {
  const plain = text.trim().replace(/^"(.*)"$/s, "$1").replace(/\\n/g, " ");
  return plain.length > 160 ? `${plain.slice(0, 157)}…` : plain;
};
const seconds = (ms: string) => {
  const value = Number(ms) / 1000;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} s`;
};

/** A labelled line of Playwright's message: "Received string: …". */
function field(error: string, ...names: string[]): string | null {
  for (const name of names) {
    const match = error.match(new RegExp(`^\\s*${name}:\\s*(.+)$`, "m"));
    if (match) return match[1]!.trim();
  }
  return null;
}

/** The script line that failed, from the code frame ("> 92 | …"). */
function failingCode(error: string): string | null {
  return error.match(/^\s*>\s*\d+\s*\|\s?(.*)$/m)?.[1]?.trim() ?? null;
}

/** The line number the error gives, counted from the top of the script. */
export function failingLine(error: string): number | null {
  const frame = error.match(/^\s*>\s*(\d+)\s*\|/m)?.[1] ?? error.match(/\bscript:(\d+):\d+/)?.[1];
  return frame ? Number(frame) : null;
}

/**
 * Where in `lines` the failure is (1-based). By the failing line's text, not
 * its number: runners have counted lines differently over time, so a number
 * can point anywhere. With several matches, the neighbouring lines of the
 * code frame pick the right one; with no frame, the number is trusted.
 */
export function locateFailure(whole: string, lines: string[]): number | null {
  // With several failures, the first one's frame: each has its own.
  const error = splitFailures(whole)[0] ?? whole;
  const frame = new Map<number, string>();
  let failing: number | null = null;
  for (const match of error.matchAll(/^\s*(>)?\s*(\d+)\s*\|\s?(.*)$/gm)) {
    const number = Number(match[2]);
    frame.set(number, match[3]!.trim());
    if (match[1]) failing = number;
  }
  const number = failingLine(error);
  if (failing === null) return number && number <= lines.length ? number : null;

  const text = frame.get(failing)!;
  const candidates = lines.flatMap((line, i) => (text && line.trim() === text ? [i + 1] : []));
  if (candidates.length === 0) return null;
  const score = (at: number) =>
    [...frame].reduce((sum, [n, t]) => sum + (t && lines[at - 1 + (n - failing!)]?.trim() === t ? 1 : 0), 0);
  return candidates.reduce((best, at) =>
    score(at) > score(best) || (score(at) === score(best) && Math.abs(at - failing!) < Math.abs(best - failing!))
      ? at
      : best,
  );
}

/** The locator the failure was about: its "Locator:" line, the wait, or the code. */
function locatorOf(error: string, code: string | null): string | null {
  const sources = [
    field(error, "Locator"),
    error.match(/waiting for (.+)$/m)?.[1] ?? null,
    error.match(/strict mode violation: (.+?) resolved to/)?.[1] ?? null,
    code,
  ];
  for (const source of sources) {
    const described = source ? describeLocator(source) : null;
    if (described) return described;
  }
  return null;
}

/** What the script did just before the failing line: “after clicking the … button”. */
function previousAction(lines: string[], failing: number | null): string | null {
  if (!failing) return null;
  for (let i = failing - 2; i >= Math.max(0, failing - 4); i--) {
    const line = lines[i] ?? "";
    if (STEP.test(line)) return null;
    if (/\.click\(/.test(line)) {
      const what = describeLocator(line);
      return what ? `after clicking ${what}` : null;
    }
    if (/\.press\(\s*['"`]Enter/.test(line)) return "after pressing Enter";
  }
  return null;
}

/**
 * The line that says what went wrong. The runner puts its own note first
 * ("Timed out after 60 s."), and a test timeout repeats itself above the
 * action it stopped ("Error: locator.fill: Test timeout of 60000ms
 * exceeded."): the "Error:" line names the action, so it is the one to read.
 */
function errorHeader(error: string): string {
  const lines = error.split("\n").filter((l) => l.trim());
  return (
    lines.find((l) => /^\s*(?:[A-Z]\w*)?Error: /.test(l)) ??
    lines.find((l) => !/^\s*Timed out after \d+/.test(l)) ??
    lines[0] ??
    ""
  );
}

/** The plain sentence for one failure, with no "where". */
function sentence(error: string, lines: string[], line: number | null): string {
  const code = failingCode(error);
  const header = errorHeader(error);
  const negated = /\.not\.to/.test(header);
  // "Timeout: 5000ms" under an assertion, or "Timeout 30000ms exceeded" in an action's line.
  const timeout = field(error, "Timeout") ?? header.match(/timeout (?:of )?(\d+)ms exceeded/i)?.[1] ?? null;
  const wait = timeout ? seconds(timeout.replace(/ms$/, "")) : null;
  const within = wait ? ` within ${wait}` : "";
  const what = locatorOf(error, code);
  const received = field(error, "Received string", "Received value", "Received array", "Received length", "Received");
  const expected = field(
    error,
    "Expected pattern",
    "Expected substring",
    "Expected string",
    "Expected value",
    "Expected length",
    "Expected",
  );
  // A `vars.NAME` the script used on the failing line: unset, it is undefined.
  const variable = code?.match(/\bvars\.([A-Z0-9_]+)/)?.[1] ?? null;

  // A value the script needed was not there — most often a variable not set
  // for the environment.
  if (/expected string, got undefined|value: expected string/.test(header) || (variable && /got undefined/.test(error))) {
    const action = header.match(/(?:locator|page)\.(fill|type|press|selectOption)\b/)?.[1];
    const target = what ?? "the field";
    return variable
      ? `could not ${action === "selectOption" ? "choose in" : "fill in"} ${target}: the variable ${variable} is not set for this environment (add it on the Environments page)`
      : `could not fill in ${target}: the value to type was empty`;
  }

  // The page's address.
  if (/toHaveURL/.test(header) && received) {
    const after = previousAction(lines, line);
    const url = unquote(received);
    return negated
      ? `${after ? `${after}, ` : ""}the page stayed on ${url}`
      : `${after ? `${after}, ` : ""}the page went to ${url} instead of ${unquote((expected ?? "").replace(/^not /, ""))}`;
  }
  if (/toHaveTitle/.test(header) && received) {
    return `the page title was ${quoted(unquote(received))}, expected ${quoted(unquote(expected ?? ""))}`;
  }

  // Something on the page.
  if (/toBeVisible|toBeAttached/.test(header)) {
    return negated
      ? `${what ?? "the element"} was still showing${wait ? ` after ${wait}` : ""}`
      : `${what ?? "the element"} did not appear${within}`;
  }
  if (/toBeHidden/.test(header)) return `${what ?? "the element"} was still showing`;
  if (/toBeEnabled|toBeDisabled|toBeChecked|toBeEditable/.test(header)) {
    const state = header.match(/toBe(\w+)/)?.[1]?.toLowerCase() ?? "";
    return `${what ?? "the element"} was ${negated ? "" : "not "}${state}`;
  }
  if (/toHaveText|toContainText|toHaveValue/.test(header)) {
    if (received && /not found/.test(received)) return `${what ?? "the element"} could not be found${within}`;
    if (received && expected) {
      const shown = unquote(received);
      const wanted = quoted(unquote(expected.replace(/^not /, "")));
      if (!shown) return `${what ?? "the element"} was empty, expected ${wanted}`;
      return /toContainText/.test(header)
        ? `${what ?? "the element"} showed ${quoted(shown)}, which does not include ${wanted}`
        : `${what ?? "the element"} showed ${quoted(shown)}, expected ${wanted}`;
    }
  }
  if (/toHaveCount/.test(header) && received && expected) {
    return `found ${unquote(received)} of ${what ?? "the element"}, expected ${unquote(expected)}`;
  }

  // Plain values — most often an API response.
  if (/expect\(received\)/.test(header)) {
    if (code && /status\(\)/.test(code) && received && expected) {
      return `the API answered ${unquote(received)} instead of ${unquote(expected)}`;
    }
    if (code && /\.ok\(\)/.test(code)) return "the API request did not succeed";
    // A text the script read off the page, checked with toContain / toMatch.
    if (/toContain\(|toMatch\(/.test(header) && received && expected) {
      const shown = unquote(received);
      const wanted = /toMatch/.test(header) ? readablePattern(unquote(expected).replace(/^\/|\/[a-z]*$/g, "")) : quoted(unquote(expected));
      const source = code ? describeLocator(code) : null;
      return shown
        ? `${source ?? "the text"} read ${quoted(shown)}, which does not include ${wanted}`
        : `${source ?? "the text"} was empty, expected it to include ${wanted}`;
    }
    if (/toHaveLength/.test(header) && received && expected) {
      return `found ${unquote(received)} item${unquote(received) === "1" ? "" : "s"}, expected ${unquote(expected)}`;
    }
    if (/toBeTruthy|toBe\(true\)/.test(header)) return `a check that should hold did not${code ? `: ${code.replace(/;$/, "")}` : ""}`;
    if (/toBeFalsy|toBe\(false\)/.test(header)) return `a check that should not hold did${code ? `: ${code.replace(/;$/, "")}` : ""}`;
    if (received && expected) return `expected ${unquote(expected)}, got ${unquote(received)}`;
  }

  // An action that could not be done.
  const action = header.match(/(?:locator|page)\.(click|fill|check|uncheck|selectOption|hover|press|type|setInputFiles)\b/)?.[1];
  if (/strict mode violation/.test(error)) {
    return `more than one ${what?.replace(/^the /, "") ?? "matching element"} is on the page, so the script could not tell which to use`;
  }
  if (action && /Timeout|waiting for/.test(error)) {
    const verb = { click: "click", fill: "fill in", check: "tick", uncheck: "untick", selectOption: "choose from", hover: "point at", press: "type in", type: "type in", setInputFiles: "upload to" }[action];
    return `could not ${verb} ${what ?? "the element"}: it was not found${within}`;
  }
  const goto = header.match(/page\.goto: (net::\w+|.*?) at (\S+)/);
  if (goto) return `could not open ${goto[2]} (${goto[1]})`;
  const testTimeout = header.match(/Test timeout of (\d+)ms exceeded/);
  if (testTimeout) return `the test did not finish within ${seconds(testTimeout[1]!)}`;

  // Not recognised: say which check failed rather than Playwright's matcher.
  const matcher = header.match(/expect\((?:received|locator|page)\)\.(?:not\.)?(\w+)\(/)?.[1];
  if (matcher) {
    return code
      ? `the check on ${what ?? "the page"} did not pass (${matcher}): ${code.replace(/^await\s+/, "").replace(/;$/, "")}`
      : `the check ${matcher} did not pass`;
  }
  return header.replace(/^\s*(Error|TimeoutError):\s*/, "").replace(/\s*\/\/.*$/, "").trim() || "the script failed";
}

/**
 * The separate failures in what a run reported. Checks do not stop a script
 * (they are soft), so one run can fail several; the runner puts their
 * messages one after another, each starting "Error: …". A note ahead of the
 * first ("Timed out after 120 s.") stays with it.
 */
export function splitFailures(error: string): string[] {
  // After a blank line, as the runner joins them — "Error: element(s) not
  // found" inside one message follows a single line break.
  const parts = error
    .split(/\n[ \t]*\n+(?=(?:[A-Z]\w*)?Error: (?!element\(s\) not found))/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length > 1 && !/^(?:[A-Z]\w*)?Error: /.test(parts[0]!)) {
    const [note, first, ...rest] = parts;
    return [`${note}\n\n${first}`, ...rest];
  }
  return parts.length ? parts : [error];
}

/** A failure that ends the script — an action, a timeout — not a check. */
function stopsTheScript(error: string): boolean {
  const header = error.split("\n").find((line) => line.trim()) ?? "";
  return !/expect\((?:received|locator|page)\)/.test(header) || /^Timed out after/.test(error);
}

/**
 * The failure as "Actual result", and whether it came before the steps.
 * `code` is the script that ran — with a sign-in case above it, if any.
 *
 * Several failures — checks go on past a failed one — read as a list, one
 * line per step that failed, in order, with whether the script got to its end.
 */
export function summariseFailure(error: string, code: string): FailureSummary {
  const failures = splitFailures(error).map((part) => summariseOne(part, code));
  const first = failures[0]!;
  // One failure, or a precondition that failed: everything after it only
  // follows from it, so it is the result.
  if (failures.length === 1 || first.beforeSteps) return { actualResult: first.actualResult, beforeSteps: first.beforeSteps };

  // Every failed check, grouped by step — a step can check several things,
  // and each one that failed is its own finding. The same check failing the
  // same way twice is said once.
  const groups: { step?: PlacedFailure["step"]; plains: string[] }[] = [];
  for (const failure of failures) {
    const key = failure.step?.number;
    let group = groups.find((g) => g.step?.number === key);
    if (!group) groups.push((group = { step: failure.step, plains: [] }));
    if (!group.plains.includes(failure.plain)) group.plains.push(failure.plain);
  }
  if (groups.length === 1 && groups[0]!.plains.length === 1) return { actualResult: first.actualResult, beforeSteps: false };

  const lines = code.split("\n");
  const ownStart = Math.max(0, lines.findIndex((l) => CASE_SEPARATOR.test(l.trim())) + 1);
  const totalSteps = new Set(lines.slice(ownStart).flatMap((l) => l.match(STEP)?.[1] ?? [])).size;
  const stepped = groups.filter((group) => group.step).length;
  const checks = groups.reduce((sum, group) => sum + group.plains.length, 0);
  const stops = stopsTheScript(splitFailures(error).at(-1)!);
  const stoppedAt = failures.at(-1)!.step;

  const heading =
    stepped === groups.length && totalSteps > 0
      ? `${stepped} of ${totalSteps} step${totalSteps === 1 ? "" : "s"} failed${checks > stepped ? ` (${checks} checks)` : ""}:`
      : `${checks} checks failed:`;
  const items = groups.flatMap((group) => {
    const label = group.step
      ? `Step ${group.step.number}${group.step.title ? ` (${group.step.title})` : ""}`
      : null;
    if (group.plains.length === 1) {
      return [label ? `- ${label}: ${group.plains[0]}.` : `- ${capitalise(group.plains[0]!)}.`];
    }
    // Several in one step: the step, then each check under it.
    return [
      ...(label ? [`- ${label}:`] : []),
      ...group.plains.map((plain) => (label ? `   • ${capitalise(plain)}.` : `- ${capitalise(plain)}.`)),
    ];
  });
  const ending = stops
    ? stoppedAt && stoppedAt.number < totalSteps
      ? `The script stopped at step ${stoppedAt.number}; the steps after it did not run.`
      : null
    : stepped < totalSteps
      ? "The other steps passed."
      : null;
  return { actualResult: [heading, ...items, ...(ending ? [ending] : [])].join("\n"), beforeSteps: false };
}

/** One failure, said and placed. */
function summariseOne(error: string, code: string): PlacedFailure {
  const lines = code.split("\n");
  const failing = locateFailure(error, lines);
  // Its own full stop off: the result adds one.
  const plain = sentence(error, lines, failing).replace(/[.\s]+$/, "");

  // Where the case's own script starts, and its first step.
  const ownStart = Math.max(0, lines.findIndex((l) => CASE_SEPARATOR.test(l.trim())) + 1);
  const firstStep = lines.findIndex((l, i) => i >= ownStart && STEP.test(l));

  // Can't place it, or the script has no steps marked: just the sentence.
  if (!failing || (firstStep === -1 && ownStart === 0)) {
    return { actualResult: `${capitalise(plain)}.`, beforeSteps: false, plain };
  }

  const index = failing - 1;
  const signInBlock = ownStart > 0 && index < ownStart;
  const beforeSteps = signInBlock || (firstStep !== -1 && index < firstStep);
  if (beforeSteps) {
    // The sign-in case run first ("Sign in first") is what broke.
    if (signInBlock) {
      const signInCase = lines[0]?.match(/Sign in first: (\S+)/)?.[1];
      return {
        actualResult: `The sign-in case${signInCase ? ` ${signInCase}` : ""} failed: ${plain}.`,
        beforeSteps: true,
        plain,
      };
    }
    // Just what led up to the failure — the comment heading it, and the lines
    // since: signing in, or another precondition.
    let heading: string | null = null;
    const lead: string[] = [];
    for (let i = index; i >= ownStart; i--) {
      const comment = lines[i]?.trim().match(/^\/\/\s*(?:Precondition:\s*)?(.+)$/i);
      if (comment && i < index) {
        heading = comment[1]!.trim().replace(/[.:]$/, "");
        break;
      }
      lead.push(lines[i] ?? "");
      if (lead.length > 4) break;
    }
    const signingIn = /password|log\s?in|sign\s?in|\/login/i.test([heading ?? "", ...lead].join("\n"));
    return {
      actualResult: signingIn
        ? `Could not sign in: ${plain}.`
        : `Before step 1${heading ? ` (${heading})` : ""}: ${plain}.`,
      beforeSteps: true,
      plain,
    };
  }

  // The step it failed in: the last step marker above the failing line.
  for (let i = index; i >= ownStart; i--) {
    const step = lines[i]?.match(STEP);
    if (step) {
      const title = step[2]?.trim().replace(/[.:]$/, "");
      return {
        actualResult: `At step ${step[1]}${title ? ` (${title})` : ""}: ${plain}.`,
        beforeSteps: false,
        plain,
        step: { number: Number(step[1]), title: title ?? "" },
      };
    }
  }
  return { actualResult: `${capitalise(plain)}.`, beforeSteps: false, plain };
}
