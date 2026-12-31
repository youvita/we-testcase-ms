/**
 * The WeTestCase runner: executes automated test runs with Playwright.
 *
 * It holds no database credentials and serves nothing. It asks the app for
 * work and reports back, all over the app's /api/runner/* routes with a shared
 * token:
 *
 *   claim → (heartbeat every 10 s) → result per test case → finish
 *
 * Each claimed run becomes a throwaway Playwright project under WORK_DIR: one
 * spec file per test case, its script wrapped in a `test(...)`, with the
 * environment's base URL and variables in scope. Playwright runs it, its JSON
 * report is read back, and every result goes to the app with its screenshot,
 * video and trace.
 *
 *   APP_URL        the app, including its base path   e.g. http://app:3000/cases
 *   RUNNER_TOKEN   the same value the app has
 *   RUNNER_NAME    shown on runs                      default: hostname
 *   WORKERS        parallel tests per run             default: 2
 *   TEST_TIMEOUT_MS  per test                         default: 120000
 *   EXPECT_TIMEOUT_MS  how long a check waits         default: 15000
 *   WORK_DIR       scratch space                      default: <runner>/.work
 *   HEADED=1       show the browser window — only where the runner has a
 *                  screen, i.e. run on your own Mac, not in Docker
 *
 * Runs with Node's own TypeScript support (Node 23.6+): `node src/index.ts`.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { RunnerItemResult, RunnerJob } from "@wetestcase/dto";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`[runner] ${name} is not set.`);
    process.exit(1);
  }
  return value;
}

const APP_URL = required("APP_URL").replace(/\/+$/, "");
const RUNNER_TOKEN = required("RUNNER_TOKEN");
const RUNNER_NAME = process.env.RUNNER_NAME?.trim() || hostname();
const WORKERS = Math.max(1, Number(process.env.WORKERS) || 2);
// Room for every check to run: a failed one no longer ends the test, and each
// waits up to EXPECT_TIMEOUT_MS before it gives up.
const TEST_TIMEOUT_MS = Math.max(5_000, Number(process.env.TEST_TIMEOUT_MS) || 120_000);
// Playwright's own default is 5 s, too short for slow test environments: a
// login whose redirect took 6 s failed although it worked.
const EXPECT_TIMEOUT_MS = Math.max(1_000, Number(process.env.EXPECT_TIMEOUT_MS) || 15_000);
const HEADED = process.env.HEADED === "1";
const POLL_MS = 3_000;
const HEARTBEAT_MS = 10_000;

const RUNNER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Inside the runner package so the specs resolve @playwright/test from its
// node_modules (or the workspace's hoisted one).
const WORK_DIR = path.resolve(process.env.WORK_DIR?.trim() || path.join(RUNNER_ROOT, ".work"));

const require = createRequire(import.meta.url);
const PLAYWRIGHT_CLI = require.resolve("@playwright/test/cli");

const log = (message: string) =>
  console.log(`${new Date().toISOString()} [runner] ${message}`);

// ---------------------------------------------------------------------------
// The app's runner API
// ---------------------------------------------------------------------------

async function api<T>(
  method: "POST",
  route: string,
  body?: unknown,
): Promise<{ status: number; data: T | null }> {
  const response = await fetch(`${APP_URL}/api/runner${route}`, {
    method,
    headers: {
      authorization: `Bearer ${RUNNER_TOKEN}`,
      ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
    },
    body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 204) return { status: 204, data: null };
  const json = (await response.json().catch(() => null)) as
    | { ok: true; data: T }
    | { ok: false; error: string }
    | null;
  if (!response.ok || !json || json.ok !== true) {
    const message = json && json.ok === false ? json.error : `HTTP ${response.status}`;
    throw new Error(`${route}: ${message}`);
  }
  return { status: response.status, data: json.data };
}

// ---------------------------------------------------------------------------
// Building the Playwright project for a run
// ---------------------------------------------------------------------------

/**
 * One spec per test case. The script is the body of the test; what it can
 * use is documented on the script editor in the app:
 *
 *   Web:  page, context, browser, request, expect, env, vars
 *   API:  request, expect, env, vars   (no browser is started)
 *
 * The project's shared helpers, if any, come first in the same test body, so
 * they can use all of that too. The script then runs in a block of its own:
 * a name it declares itself (an older copy of a helper) shadows the helper's
 * instead of failing as declared twice.
 *
 * The environment is written into the spec itself rather than a file beside
 * it, so the spec has no module-format assumptions about how to read one.
 */
function specSource(job: RunnerJob, item: RunnerJob["items"][number]): string {
  const env = {
    name: job.environment.name,
    webUrl: job.environment.webBaseUrl,
    apiUrl: job.environment.apiBaseUrl,
    // Older apps send neither; their items are all on the Web site.
    adminUrl: job.environment.adminBaseUrl ?? null,
  };
  const isApi = item.platform === "API";
  // A Web case on the Admin site opens its pages on the Admin base URL.
  const siteUrl = item.site === "ADMIN" ? env.adminUrl : env.webUrl;
  const baseURL = isApi ? env.apiUrl : siteUrl;
  // In a Web case, `request` is for setting up data through the API.
  const requestRoot = isApi ? env.apiUrl : (env.apiUrl ?? siteUrl);
  const fixtures = isApi ? "{ request }" : "{ page, context, browser, request }";
  const helpers = job.run.helpers?.trim() ?? "";

  // Values a case save()s for the cases after it, kept beside the specs: the
  // worker may restart between cases (it does after a failure), so not in memory.
  const savedFile = path.join(WORK_DIR, `run-${job.run.id}`, "saved-values.json");

  return `import { test as base, expect as stopAtFirst } from "@playwright/test";
import * as savedFs from "node:fs";

// A failed check does not end the test: the script goes on to its last step,
// and the result lists every step that failed — as a tester running the case
// by hand would. An action that cannot be done (a button that is not there)
// still stops it. expect.soft and expect.poll work as before.
//
// It also notes each element a check is about, for the mark on a pass. Only
// noted, never called through: a wrapper around the check itself would put
// its own line in the error instead of the script's. "Not there" checks have
// no element to show.
const checked = [];
const isLocator = (value) => typeof value?.boundingBox === "function" && typeof value?.count === "function";
const noting = (check) =>
  new Proxy(check, {
    apply(target, self, args) {
      const matchers = Reflect.apply(target, self, args);
      if (!isLocator(args[0])) return matchers;
      return new Proxy(matchers, {
        get(all, key) {
          if (typeof key === "string" && key.startsWith("to") && key !== "toBeHidden") checked.push(args[0]);
          return Reflect.get(all, key);
        },
      });
    },
    get(target, key) {
      if (key === "soft") return noting(target.soft);
      if (key === "configure") return (options) => noting(target.configure(options));
      return Reflect.get(target, key);
    },
  });
const expect = noting(stopAtFirst.configure({ soft: true }));

const env = ${JSON.stringify(env)};
const vars = ${JSON.stringify(job.environment.vars)};
const requestRoot = ${JSON.stringify(requestRoot)};
const siteUrl = ${JSON.stringify(siteUrl)};

// Secret values never leave the test: the outline records what was typed
// into fields, a password included.
const secrets = ${JSON.stringify(job.environment.secretKeys)}.map((k) => vars[k]).filter((v) => v && v.length >= 3);
const mask = (text) => secrets.reduce((out, secret) => out.split(secret).join("••••"), String(text));

// Paths join onto the base URL as text: "/users" on ".../api/v1" is
// ".../api/v1/users". Standard URL resolution would drop "/api/v1", which is
// never what a tester means. Full URLs are left alone.
const join = (root, url) =>
  typeof url !== "string" || !root || /^[a-z][a-z0-9+.-]*:/i.test(url)
    ? url
    : root.replace(/[/]+$/, "") + "/" + url.replace(/^[/]+/, "");

// Requests that went wrong — an error status or no answer at all. They are
// often the real reason a test failed (a 401 at login, a 500 on save), and
// are attached for the run page and for Claude. Page loads and API calls
// only; a missing image or font is not the story.
const failedRequests = [];
const noteFailure = (method, url, status, statusText) => {
  if (failedRequests.length < 50) {
    failedRequests.push({ method, url: mask(String(url).slice(0, 300)), status, statusText: mask(String(statusText ?? "")) });
  }
};
const worthNoting = (type) => type === "document" || type === "xhr" || type === "fetch";

// \`await capture("Customer found")\` in a script: a screenshot of that
// moment, labelled, beside the one taken when the test ends — for when the
// end is not the moment that shows the result. Never fails the test.
let captured = 0;
const captureWith = (page) => async (label) => {
  captured += 1;
  const name = String(label ?? "").replace(/[\\\\/:*?"<>|\\r\\n]+/g, " ").replace(/\\s+/g, " ").trim().slice(0, 80) || "Step " + captured;
  try {
    await test.info().attach("capture " + String(captured).padStart(2, "0") + " " + name, {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  } catch {
    // A page that is gone has nothing to show.
  }
};

// \`const otp = await ask("Enter the SMS code")\`: the test waits while the
// run page shows the question in an input box, and goes on with what a
// person types — for values no variable can hold, like a one-time code. The
// answer is masked like a secret. No answer in time fails the step.
const ask = async (question, options = {}) => {
  const seconds = Math.min(600, Math.max(10, Math.round(Number(options.timeoutSeconds) || 180)));
  const appUrl = process.env.WTC_APP_URL;
  const token = process.env.WTC_ASK_TOKEN;
  if (!appUrl || !token) throw new Error("ask() needs a runner that supports it — update the runner.");
  // Waiting for a person does not count against the test's own time.
  test.setTimeout(test.info().timeout + (seconds + 15) * 1000);
  const route = appUrl + "/api/runner/runs/${job.run.id}/prompts";
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const created = await fetch(route, {
    method: "POST",
    headers,
    body: JSON.stringify({ label: ${JSON.stringify(item.tcId)}, question: String(question), timeoutSeconds: seconds }),
  });
  const body = await created.json().catch(() => null);
  if (!created.ok || !body?.data?.id) throw new Error("ask(): the app did not take the question (" + created.status + ").");
  console.log("[ask] " + JSON.stringify(String(question)) + " — waiting up to " + seconds + " s for an answer on the run page");
  const deadline = Date.now() + (seconds + 5) * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const polled = await fetch(route + "/" + body.data.id, { headers }).catch(() => null);
    const state = polled?.ok ? (await polled.json().catch(() => null))?.data : null;
    if (state?.status === "answered") {
      const answer = String(state.answer);
      if (answer.length >= 3) secrets.push(answer);
      console.log("[ask] " + JSON.stringify(String(question)) + " — answered");
      return answer;
    }
    if (state?.status === "expired") break;
  }
  throw new Error("Nobody answered " + JSON.stringify(String(question)) + " on the run page within " + seconds + " s.");
};

// \`save("qrId", body.data.qrId)\` in a script: the value goes to every case
// that runs after this one in the same run — a scenario's later steps — as
// vars.qrId, over an environment variable of that name. Anything JSON can
// hold. \`save("token", t, { secret: true })\` masks it wherever it shows.
const savedFile = ${JSON.stringify(savedFile)};
const readSaved = () => {
  try {
    const saved = JSON.parse(savedFs.readFileSync(savedFile, "utf8"));
    return { values: saved.values ?? {}, secret: saved.secret ?? [] };
  } catch {
    return { values: {}, secret: [] };
  }
};
const loadSaved = () => {
  const saved = readSaved();
  Object.assign(vars, saved.values);
  for (const key of saved.secret) {
    const text = String(saved.values[key] ?? "");
    if (text.length >= 3) secrets.push(text);
  }
};
const save = (name, value, options = {}) => {
  const key = String(name ?? "").trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error("save(): name the value like a variable, e.g. save('qrId', …) — not " + JSON.stringify(name) + ".");
  }
  if (value === undefined) {
    throw new Error("save(" + JSON.stringify(key) + "): there is no value to save — it is undefined. Check the field it was read from.");
  }
  const saved = readSaved();
  saved.values[key] = value;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (options.secret) {
    saved.secret = [...new Set([...saved.secret, key])];
    if (text.length >= 3) secrets.push(text);
  }
  savedFs.writeFileSync(savedFile, JSON.stringify(saved));
  vars[key] = value;
  console.log("[save] " + key + (options.secret ? " (secret)" : " = " + mask(text).slice(0, 200)));
};

// Every call the script makes through \`request\`, with what it sent and what
// came back — the run page shows them, so QA sees an API's answer without
// opening the trace. Secrets masked, bodies cut short.
const apiCalls = [];
const clip = (text, max = 6000) =>
  text.length > max ? text.slice(0, max) + "\\n… (" + (text.length - max) + " more characters)" : text;
const describeRequestBody = (options) => {
  if (!options) return null;
  if (options.multipart) return "(multipart form)";
  const value = options.form ?? options.data;
  if (value === undefined || value === null) return null;
  try {
    if (Buffer.isBuffer(value)) return "(" + value.length + " bytes)";
    const text =
      typeof value === "string"
        ? value
        : options.form
          ? new URLSearchParams(value).toString()
          : JSON.stringify(value, null, 2);
    return clip(mask(text));
  } catch {
    return "(could not be shown)";
  }
};
const describeResponseBody = async (response) => {
  try {
    const type = String(response.headers()["content-type"] ?? "");
    const bytes = await response.body();
    if (bytes.length === 0) return null;
    if (type && !/json|text|xml|html|javascript|x-www-form-urlencoded/i.test(type)) {
      return "(" + bytes.length + " bytes of " + type.split(";")[0] + ")";
    }
    let text = bytes.toString("utf8");
    if (/json/i.test(type) || /^\\s*[[{]/.test(text)) {
      try {
        // A very long value (a base64 image) is shortened, not the whole body
        // cut: the JSON stays whole and the fields after it stay in.
        text = JSON.stringify(
          JSON.parse(text),
          (key, value) =>
            typeof value === "string" && value.length > 1000
              ? value.slice(0, 60) + "… (" + value.length + " characters)"
              : value,
          2,
        );
      } catch {
        // Not valid JSON after all: show it as it came.
      }
    }
    return clip(mask(text));
  } catch {
    return null;
  }
};
// Headers as the evidence shows them: names in lower case, credentials hidden
// ("Bearer ***"), and secret values masked anywhere else.
const describeHeaders = (headers) => {
  const out = {};
  for (const [name, raw] of Object.entries(headers ?? {})) {
    const key = name.toLowerCase();
    const value = String(raw);
    out[key] = /^(proxy-)?authorization$/.test(key)
      ? value.replace(/^(\\S+\\s+)?\\S.*$/, (whole, scheme) => (scheme ?? "") + "***")
      : /cookie|token|secret|api-?key|password/.test(key)
        ? "***"
        : mask(value);
  }
  return out;
};
// What was sent: the script's headers, and the JSON content type Playwright
// adds to an object body.
const sentHeaders = (options) => {
  const headers = describeHeaders(options?.headers);
  if (!headers["content-type"] && options?.data !== undefined && typeof options.data === "object" && !Buffer.isBuffer(options.data)) {
    headers["content-type"] = "application/json";
  }
  if (!headers["content-type"] && options?.form) headers["content-type"] = "application/x-www-form-urlencoded";
  return headers;
};
const noteCall = (call) => {
  if (apiCalls.length < 50) apiCalls.push(call);
};

const test = base.extend({
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    page.goto = (url, options) => goto(join(siteUrl, url), options);
    page.on("response", (response) => {
      const request = response.request();
      if (response.status() >= 400 && worthNoting(request.resourceType())) {
        noteFailure(request.method(), response.url(), response.status(), response.statusText());
      }
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "failed";
      // An aborted request is the browser moving on, not a failure.
      if (worthNoting(request.resourceType()) && !/ERR_ABORTED/.test(reason)) {
        noteFailure(request.method(), request.url(), null, reason);
      }
    });
    // Native alert/confirm/prompt popups are not part of the page, so they
    // are in no screenshot or outline. Say so in the output. Listening stops
    // Playwright's own dismissing, so dismiss here unless the script handles
    // the popup itself (it added a listener of its own).
    page.on("dialog", async (dialog) => {
      const handled = page.listenerCount("dialog") > 1;
      console.log(
        "[browser " + dialog.type() + "] " + JSON.stringify(mask(dialog.message())) +
          (handled
            ? " — handled by the script"
            : " — dismissed (Cancel), because the script did not handle it. To accept it, call page.once(\\"dialog\\", (d) => d.accept()) before the click that opens it."),
      );
      if (!handled) await dialog.dismiss().catch(() => {});
    });
${
  job.run.liveToken
    ? `
    // "Watch live": Chrome sends a frame whenever the page changes; the
    // newest goes to the app a few times a second, for the run page.
    const cdp = await page.context().newCDPSession(page);
    let sentAt = 0;
    cdp.on("Page.screencastFrame", (frame) => {
      cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
      const now = Date.now();
      if (now - sentAt < 300) return;
      sentAt = now;
      fetch(process.env.WTC_APP_URL + "/api/runner/live/${item.id}", {
        method: "POST",
        headers: { authorization: "Bearer " + process.env.WTC_LIVE_TOKEN, "content-type": "image/jpeg" },
        body: Buffer.from(frame.data, "base64"),
      }).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1024, maxHeight: 768 });
    await use(page);
    await cdp.send("Page.stopScreencast").catch(() => {});
`
    : `
    await use(page);
`
}  },
  request: async ({ request }, use) => {
    // Playwright's get/post/… call \`this.fetch\` themselves, so wrapping both
    // would see every call twice. All of them go straight to the original
    // fetch instead, which is what get/post/… do with the method set.
    const fetchOriginal = request.fetch.bind(request);
    for (const method of ["get", "post", "put", "patch", "delete", "head", "fetch"]) {
      const send =
        method === "fetch"
          ? fetchOriginal
          : (url, options) => fetchOriginal(url, { ...options, method: method.toUpperCase() });
      request[method] = async (url, options) => {
        const target = join(requestRoot, url);
        const verb = method === "fetch" ? String(options?.method ?? "GET").toUpperCase() : method.toUpperCase();
        const startedAt = Date.now();
        const requestBody = describeRequestBody(options);
        try {
          const response = await send(target, options);
          if (response.status() >= 400) noteFailure(verb, response.url(), response.status(), response.statusText());
          noteCall({
            method: verb,
            url: mask(String(response.url()).slice(0, 500)),
            status: response.status(),
            statusText: mask(String(response.statusText() ?? "")),
            startedAt: new Date(startedAt).toISOString(),
            durationMs: Date.now() - startedAt,
            requestHeaders: sentHeaders(options),
            requestBody,
            responseHeaders: describeHeaders(response.headers()),
            responseType: String(response.headers()["content-type"] ?? "").split(";")[0] || null,
            responseBody: await describeResponseBody(response),
          });
          return response;
        } catch (error) {
          const reason = String(error?.message ?? error).split("\\n")[0];
          noteFailure(verb, typeof target === "string" ? target : "(request)", null, reason);
          noteCall({
            method: verb,
            url: mask(String(typeof target === "string" ? target : "(request)").slice(0, 500)),
            status: null,
            statusText: mask(reason),
            startedAt: new Date(startedAt).toISOString(),
            durationMs: Date.now() - startedAt,
            requestHeaders: sentHeaders(options),
            requestBody,
            responseType: null,
            responseBody: null,
          });
          throw error;
        }
      };
    }
    await use(request);
  },
});

test.use({ baseURL: ${JSON.stringify(baseURL ?? undefined)} });

test.afterEach(async ({}, testInfo) => {
  if (failedRequests.length) {
    await testInfo.attach("network-errors", {
      body: JSON.stringify(failedRequests),
      contentType: "application/json",
    });
  }
  if (apiCalls.length) {
    await testInfo.attach("api-calls", {
      body: JSON.stringify(apiCalls),
      contentType: "application/json",
    });
  }
});
${
  isApi
    ? ""
    : `
// The page as the test left it, as text: every field and button with its
// role and name. It is what Claude reads to repair a script or explain a
// failure, and QA can read it too.
test.afterEach(async ({ page }, testInfo) => {
  try {
    const outline = await page.locator("body").ariaSnapshot({ timeout: 5000 });
    await testInfo.attach("page-snapshot", {
      body: mask("URL: " + page.url() + "\\nTitle: " + (await page.title()) + "\\n\\n" + outline.slice(0, 60000)),
      contentType: "text/plain",
    });
  } catch {
    // A page that is gone or never opened has nothing to describe.
  }
});

// An element as a tester would say it: getByRole("button", { name: "Save" })
// is “Save” button.
const inWords = (expression) => {
  const quotedName = expression.match(/name:\\s*(?:'([^']*)'|"([^"]*)"|\\/([^/]*)\\/)/) ??
    expression.match(/^(?!getByRole)\\w+\\(\\s*(?:'([^']*)'|"([^"]*)"|\\/([^/]*)\\/)/);
  const name = quotedName ? quotedName.slice(1).find(Boolean) : null;
  const ROLES = { searchbox: "search field", textbox: "field", combobox: "dropdown", listbox: "list", checkbox: "checkbox", radio: "option", menuitem: "menu item", img: "image", alert: "message" };
  const rawRole = expression.match(/^getByRole\\(\\s*['"](\\w+)/)?.[1];
  const role = rawRole ? (ROLES[rawRole] ?? rawRole) : null;
  return [name ? "“" + name + "”" : null, role].filter(Boolean).join(" ") || expression.slice(0, 80);
};

// One more screenshot, with a box drawn around an element and a note on it.
const attachMarked = async (page, testInfo, { box, label, color, name }) => {
  await page.evaluate(
    ({ box, label, color }) => {
      const mark = document.createElement("div");
      mark.id = "__wtc_mark";
      mark.style.cssText =
        "position:fixed;inset:0;pointer-events:none;z-index:2147483647;font:600 13px/1.35 system-ui,sans-serif";
      if (box) {
        const ring = document.createElement("div");
        ring.style.cssText =
          "position:absolute;border:3px solid " + color + ";border-radius:6px;box-shadow:0 0 0 4px " + color + "40";
        ring.style.left = box.x - 5 + "px";
        ring.style.top = box.y - 5 + "px";
        ring.style.width = box.width + 10 + "px";
        ring.style.height = box.height + 10 + "px";
        mark.appendChild(ring);
      }
      const note = document.createElement("div");
      note.textContent = label;
      note.style.cssText =
        "position:absolute;max-width:60%;padding:6px 10px;border-radius:6px;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25);background:" + color;
      if (box) {
        note.style.left = Math.max(4, box.x - 5) + "px";
        note.style.top = (box.y > 44 ? box.y - 40 : box.y + box.height + 10) + "px";
      } else {
        note.style.left = "50%";
        note.style.top = "16px";
        note.style.transform = "translateX(-50%)";
      }
      mark.appendChild(note);
      document.documentElement.appendChild(mark);
    },
    { box, label: mask(label), color },
  );
  await testInfo.attach("capture 99 " + name, {
    body: await page.screenshot({ timeout: 5000 }),
    contentType: "image/png",
  });
  await page.evaluate(() => document.getElementById("__wtc_mark")?.remove());
};

// Where it failed, marked on the page: the element the failing step was
// about, boxed in red — or, when it is not on the page at all, a note saying
// so. Read from Playwright's own message ("waiting for getByRole(…)",
// "Locator: …"); a failure that names no element gets no extra screenshot.
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const text = testInfo.errors
    .map((error) => String(error.message ?? ""))
    .join("\\n")
    .replace(/\\u001b\\[[0-9;]*m/g, "");
  const named = text.match(/(?:waiting for|Locator:)\\s+((?:getBy\\w+|locator|frameLocator)\\(.*)$/m);
  if (!named) return;
  const expression = named[1].trim();
  let locator;
  try {
    locator = new Function("page", "return page." + expression)(page);
    if (!locator || typeof locator.count !== "function") return;
  } catch {
    return;
  }
  try {
    const count = await locator.count();
    if (count) await locator.first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    const box = count ? await locator.first().boundingBox() : null;
    await attachMarked(page, testInfo, {
      box,
      label: (box ? "Failed here: " : "Not on this page: ") + inWords(expression),
      color: "#dc2626",
      name: "Where it failed",
    });
  } catch {
    // A page that is gone has nothing to mark.
  }
});

// Where it passed: the last element the script checked that is still on the
// screen, boxed in green. A check of the whole page, or of no element at all
// (an address, a value), has nothing to point at and gets no extra screenshot.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== "passed" || testInfo.expectedStatus !== "passed") return;
  // Drawing must not turn a pass that took most of its time into a timeout.
  testInfo.setTimeout(testInfo.timeout + 15000);
  try {
    for (const locator of checked.slice(-10).reverse()) {
      const element = locator.first();
      // The element's own page: it may be in a tab the script opened.
      const page = locator.page();
      if (page.isClosed() || !(await element.isVisible().catch(() => false))) continue;
      await element.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      const box = await element.boundingBox({ timeout: 2000 }).catch(() => null);
      const view = page.viewportSize();
      if (!box || (view && box.width >= view.width * 0.9 && box.height >= view.height * 0.9)) continue;
      await attachMarked(page, testInfo, {
        box,
        label: "Passed: " + inWords(String(locator)),
        color: "#15803d",
        name: "Where it passed",
      });
      return;
    }
  } catch {
    // A page that is gone has nothing to mark.
  }
});
`
}
test(${JSON.stringify(`${item.tcId} ${item.title}`)}, async (${fixtures}) => {
const capture = ${isApi ? "async () => {}" : "captureWith(page)"};
loadSaved();
${helpers ? `${HELPERS_START}\n${helpers}\n// ---- end of shared helpers ----\n{\n` : ""}${SCRIPT_START}
${item.code}
// ---- end of script ----
${helpers ? "}\n" : ""}});
`;
}

const HELPERS_START = "// ---- shared helpers ----";
const SCRIPT_START = "// ---- script ----";

/** How many lines of a spec sit above the line that opens `marker`'s block: 0 when it has none. */
function linesAbove(spec: string, marker: string): number {
  return spec.split("\n").indexOf(marker) + 1;
}


/**
 * Signing in once for a run: the sign-in spec runs first and saves the signed-
 * in browser (cookies and local storage) to `authFile`; the Web cases that
 * share it start from that file. Everything else runs as usual.
 */
type SharedSignIn = { setupFile: string; sharedFiles: string[]; otherFiles: string[]; authFile: string };

function projectsSource(shared: SharedSignIn | null): string {
  if (!shared) return `[{ name: "chromium", use: { browserName: "chromium" } }]`;
  const projects = [
    `{ name: "sign-in", testMatch: ${JSON.stringify([shared.setupFile])}, use: { browserName: "chromium" } }`,
    // If signing in fails, these do not run; each is reported as blocked by it.
    `{ name: "signed-in", testMatch: ${JSON.stringify(shared.sharedFiles)}, dependencies: ["sign-in"], use: { browserName: "chromium", storageState: ${JSON.stringify(shared.authFile)} } }`,
    ...(shared.otherFiles.length
      ? [`{ name: "chromium", testMatch: ${JSON.stringify(shared.otherFiles)}, use: { browserName: "chromium" } }`]
      : []),
  ];
  return `[\n    ${projects.join(",\n    ")},\n  ]`;
}

function configSource(job: RunnerJob, shared: SharedSignIn | null = null): string {
  return `import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  outputDir: "./results",
  // "In order": one worker, files in their numbered order — for cases that
  // build on each other's data. Otherwise side by side.
  fullyParallel: ${!job.run.inOrder},
  workers: ${job.run.inOrder ? 1 : WORKERS},
  timeout: ${TEST_TIMEOUT_MS},
  expect: { timeout: ${EXPECT_TIMEOUT_MS} },
  retries: 0,
  reporter: [["json", { outputFile: "report.json" }]],
  use: {
    // Evidence for every result, not just failures: a pass with a screenshot
    // is something QA can show; one without is a claim.
    trace: "on",
    screenshot: "on",
    video: "retain-on-failure",
    ignoreHTTPSErrors: true,
    // A click or fill on something that is not there gives up as a check
    // does, rather than using up the whole test's time.
    actionTimeout: ${EXPECT_TIMEOUT_MS},
    headless: ${!HEADED},
    // Slows every browser action when someone is watching the run.
    launchOptions: { slowMo: ${job.run.slowMoMs} },
  },
  projects: ${projectsSource(shared)},
});
`;
}

// ---------------------------------------------------------------------------
// Reading Playwright's JSON report
// ---------------------------------------------------------------------------

/** A file attachment has `path`; one attached as data has base64 `body`. */
type ReportAttachment = { name: string; contentType: string; path?: string; body?: string };
type ReportResult = {
  status: "passed" | "failed" | "timedOut" | "skipped" | "interrupted";
  duration: number;
  errors?: { message?: string }[];
  error?: { message?: string };
  stdout?: ({ text?: string } | { buffer?: string })[];
  stderr?: ({ text?: string } | { buffer?: string })[];
  attachments?: ReportAttachment[];
};
type ReportSpec = { file: string; tests: { results: ReportResult[] }[] };
type ReportSuite = { specs?: ReportSpec[]; suites?: ReportSuite[] };
type Report = {
  suites?: ReportSuite[];
  errors?: { message?: string; location?: { file?: string } }[];
};

function collectSpecs(suites: ReportSuite[] = [], into: ReportSpec[] = []): ReportSpec[] {
  for (const suite of suites) {
    into.push(...(suite.specs ?? []));
    collectSpecs(suite.suites, into);
  }
  return into;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
/** The generated spec's path means nothing to QA; call it what it is. */
const SPEC_PATH = /\S*\/run-[^/\s]+\/\d{4}-[a-z0-9]+\.spec\.ts/g;
const clean = (text: string) => text.replace(ANSI, "").replace(SPEC_PATH, "script").trim();

/**
 * Drop Playwright's "Browser logs" block from an error: the browser's launch
 * command and process chatter, thousands of characters that push the code
 * frame — which line was running — past what is stored.
 */
const withoutBrowserLogs = (text: string) =>
  text
    .split("\n")
    .filter((line) => !/^\s*(Browser logs:|<launching>|<launched>|\[pid=\d+\])/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");

function outputText(chunks: ReportResult["stdout"] = []): string {
  return chunks
    .map((chunk) =>
      "text" in chunk && chunk.text
        ? chunk.text
        : "buffer" in chunk && chunk.buffer
          ? Buffer.from(chunk.buffer, "base64").toString("utf8")
          : "",
    )
    .join("");
}

/**
 * A script that throws before it tests anything — a typo'd method, an
 * undefined variable — is a broken script, not a failing product. Recording it
 * as a test failure would put a false red on the case, so it is ERROR.
 */
const SCRIPT_BUG = /^(TypeError|ReferenceError|SyntaxError)\b/;

function itemResult(result: ReportResult): RunnerItemResult {
  const messages = (result.errors?.length ? result.errors : result.error ? [result.error] : [])
    .map((e) => withoutBrowserLogs(clean(e.message ?? "")))
    .filter(Boolean);
  const error = messages.join("\n\n") || undefined;
  const logText = clean(outputText(result.stdout) + outputText(result.stderr));

  let status: RunnerItemResult["status"];
  switch (result.status) {
    case "passed":
      status = "PASSED";
      break;
    case "failed":
    case "timedOut":
      status = error && SCRIPT_BUG.test(error) ? "ERROR" : "FAILED";
      break;
    default:
      status = "SKIPPED";
  }

  return {
    status,
    durationMs: Math.round(result.duration),
    error:
      result.status === "timedOut"
        ? `Timed out after ${Math.round(TEST_TIMEOUT_MS / 1000)} s.${error ? `\n\n${error}` : ""}`
        : error,
    log: logText || undefined,
  };
}

const ARTIFACT_FIELDS: Record<string, "screenshot" | "video" | "trace" | "snapshot" | "network" | "requests"> = {
  screenshot: "screenshot",
  video: "video",
  trace: "trace",
  "page-snapshot": "snapshot",
  "network-errors": "network",
  "api-calls": "requests",
};

/**
 * Make an error's line numbers count from the top of the script, not of the
 * generated spec around it — so "line 18" is line 18 of what QA sees. Lines
 * of the wrapper itself (zero or below) keep their spec numbers.
 *
 * A line in the project's shared helpers is named as one ("helpers 3 |"),
 * counted from the top of the helpers, so it is never read as a line of the
 * case's own script.
 */
function renumber(text: string | undefined, offset: number, helpers?: Helpers): string | undefined {
  if (!text || !offset) return text;
  const line = (spec: number, scriptLabel: (n: number) => string, helperLabel: (n: number) => string, whole: string) => {
    if (helpers && spec > helpers.above && spec <= helpers.above + helpers.lines) return helperLabel(spec - helpers.above);
    return spec - offset > 0 ? scriptLabel(spec - offset) : whole;
  };
  return text
    .replace(/script:(\d+):(\d+)/g, (whole, n: string, col: string) =>
      line(Number(n), (l) => `script:${l}:${col}`, (l) => `helpers:${l}:${col}`, whole),
    )
    .replace(/^(\s*>?\s*)(\d+)( \|)/gm, (whole, lead: string, n: string, bar: string) =>
      line(Number(n), (l) => `${lead}${l}${bar}`, (l) => `${lead}helpers ${l}${bar}`, whole),
    );
}

/** Where a spec's shared helpers sit: the lines above them, and how many there are. */
type Helpers = { above: number; lines: number };

function helpersIn(spec: string, job: RunnerJob): Helpers | undefined {
  const helpers = job.run.helpers?.trim();
  const above = linesAbove(spec, HELPERS_START);
  return helpers && above ? { above, lines: helpers.split("\n").length } : undefined;
}

/** The current run's secret values, masked out of what is reported. */
let currentSecrets: string[] = [];
const maskSecrets = (text: string | undefined) =>
  text === undefined
    ? undefined
    : currentSecrets.reduce((out, secret) => out.split(secret).join("••••"), text);

async function reportItem(
  itemId: string,
  result: RunnerItemResult,
  attachments: ReportAttachment[] = [],
) {
  const form = new FormData();
  form.append(
    "result",
    JSON.stringify({ ...result, error: maskSecrets(result.error), log: maskSecrets(result.log) }),
  );
  for (const attachment of attachments) {
    // A script's capture("…"): a screenshot named after its label.
    const captured = attachment.name.startsWith("capture ") ? attachment.name.slice("capture ".length) : null;
    const field = captured ? "screenshot" : ARTIFACT_FIELDS[attachment.name];
    if (!field || (!attachment.path && !attachment.body)) continue;
    try {
      const bytes = attachment.path
        ? await readFile(attachment.path)
        : Buffer.from(attachment.body!, "base64");
      form.append(
        field,
        new Blob([new Uint8Array(bytes)], { type: attachment.contentType }),
        attachment.path
          ? path.basename(attachment.path)
          : captured
            ? `${captured}.png`
            : `${attachment.name}.txt`,
      );
    } catch {
      // Missing evidence should not lose the result itself.
    }
  }
  await api("POST", `/items/${itemId}/result`, form);
}

// ---------------------------------------------------------------------------
// Running one job
// ---------------------------------------------------------------------------

function stop(child: ChildProcess) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 5_000).unref();
}

function runPlaywright(
  dir: string,
  tokens: { liveToken?: string | null; askToken?: string | null } = {},
  extraArgs: string[] = [],
): ChildProcess {
  const { liveToken, askToken } = tokens;
  // Scripts run in this process and are written by people, so it never sees
  // the runner's own token. Watching live, it gets one good only for frames.
  const { RUNNER_TOKEN: _withheld, ...env } = process.env;
  return spawn(
    process.execPath,
    [PLAYWRIGHT_CLI, "test", "--config", path.join(dir, "playwright.config.ts"), ...extraArgs],
    {
      cwd: dir,
      env: {
        ...env,
        CI: "1",
        FORCE_COLOR: "0",
        ...(liveToken || askToken ? { WTC_APP_URL: APP_URL } : {}),
        ...(liveToken ? { WTC_LIVE_TOKEN: liveToken } : {}),
        // Good only for this run's ask() questions.
        ...(askToken ? { WTC_ASK_TOKEN: askToken } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

const exited = (child: ChildProcess) =>
  new Promise<void>((resolve) => child.on("close", () => resolve()));

async function readReport(dir: string): Promise<Report | null> {
  try {
    return JSON.parse(await readFile(path.join(dir, "report.json"), "utf8")) as Report;
  } catch {
    return null;
  }
}

/**
 * Find the specs Playwright cannot load, and set them aside.
 *
 * Playwright loads every spec before running any, so one script with a
 * syntax error would otherwise fail the whole run. A `--list` pass (load
 * only, nothing runs) reports which files broke; those are renamed out of the
 * way and the pass repeats until the rest load cleanly. It is Playwright's
 * own parser, so valid TypeScript is never mistaken for an error.
 */
async function setAsideBrokenSpecs(
  dir: string,
  files: string[],
): Promise<{ broken: Map<string, string>; fatal: string | null }> {
  const broken = new Map<string, string>();
  for (let pass = 0; pass < 5; pass += 1) {
    await rm(path.join(dir, "report.json"), { force: true });
    await exited(runPlaywright(dir, {}, ["--list"]));
    const report = await readReport(dir);
    const errors = report?.errors ?? [];
    if (errors.length === 0) return { broken, fatal: null };

    let found = false;
    for (const error of errors) {
      const where = `${error.location?.file ?? ""}\n${error.message ?? ""}`;
      const file = files.find((f) => !broken.has(f) && where.includes(f));
      if (!file) continue;
      broken.set(file, clean(error.message ?? "The script could not be loaded."));
      await rm(path.join(dir, file), { force: true });
      found = true;
    }
    // Every script is broken: nothing left to load, and another pass would
    // only report "no tests found".
    if (broken.size === files.length) return { broken, fatal: null };
    // Errors that belong to no spec are about the project itself.
    if (!found) {
      return { broken, fatal: errors.map((e) => clean(e.message ?? "")).join("\n\n") };
    }
  }
  return { broken, fatal: "Too many scripts failed to load." };
}

const SIGN_IN_FILE = "0000-sign-in.spec.ts";
const SIGN_IN_HEADER = /^\/\/ ---- Sign in first: (\S+) ----$/;
const CASE_HEADER = /^\/\/ ---- (?!Sign in first)[^\n]* ----$/;

/**
 * A Web case's code opened by the run's sign-in script: the sign-in part, and
 * the case's own, with the line its own part starts on (0-based).
 */
function splitSignIn(item: RunnerJob["items"][number]): { signInCode: string; caseCode: string; codeStartsAt: number } | null {
  if (item.platform !== "WEB") return null;
  const lines = item.code.split("\n");
  if (!SIGN_IN_HEADER.test(lines[0] ?? "")) return null;
  const header = lines.findIndex((line, index) => index > 0 && CASE_HEADER.test(line));
  if (header === -1) return null;
  return {
    signInCode: lines.slice(1, header).join("\n").trimEnd(),
    caseCode: lines.slice(header + 1).join("\n"),
    codeStartsAt: header + 1,
  };
}

/** The sign-in a run shares: its case and script, from the first case that opens with it. */
function sharedSignIn(items: RunnerJob["items"]): { tcId: string; site: RunnerJob["items"][number]["site"]; code: string } | null {
  for (const item of items) {
    const split = splitSignIn(item);
    // The app opens only cases on the sign-in case's own site with it.
    if (split) return { tcId: item.code.split("\n")[0]!.match(SIGN_IN_HEADER)![1]!, site: item.site, code: split.signInCode };
  }
  return null;
}

async function executeRun(job: RunnerJob) {
  currentSecrets = job.environment.secretKeys
    .map((key) => job.environment.vars[key])
    .filter((value): value is string => typeof value === "string" && value.length >= 3);
  const dir = path.join(WORK_DIR, `run-${job.run.id}`);
  const label = `${job.run.label} (${job.run.projectName}, ${job.items.length} case${job.items.length === 1 ? "" : "s"}, ${job.environment.name})`;
  log(`starting ${label}`);

  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  // The specs are TypeScript modules; say which kind, whatever the package
  // above them declares.
  await writeFile(path.join(dir, "package.json"), '{ "type": "commonjs" }\n');
  const fileToItem = new Map<string, RunnerJob["items"][number]>();
  // How many lines of wrapper sit above each script in its spec — less the
  // sign-in lines, for a case that shares the run's sign-in, so a line number
  // still counts from the top of the code the app shows.
  const offsets = new Map<string, number>();
  const helpersAt = new Map<string, Helpers | undefined>();
  const signIn = job.run.signInOnce ? sharedSignIn(job.items) : null;
  const shared: SharedSignIn | null = signIn
    ? { setupFile: SIGN_IN_FILE, sharedFiles: [], otherFiles: [], authFile: path.join(dir, "signed-in.json") }
    : null;
  for (const [index, item] of job.items.entries()) {
    const file = `${String(index + 1).padStart(4, "0")}-${item.id}.spec.ts`;
    fileToItem.set(file, item);
    const split = signIn ? splitSignIn(item) : null;
    const code = split?.caseCode ?? item.code;
    const spec = specSource(job, { ...item, code });
    offsets.set(item.id, linesAbove(spec, SCRIPT_START) - (split?.codeStartsAt ?? 0));
    helpersAt.set(item.id, helpersIn(spec, job));
    await writeFile(path.join(dir, file), spec);
    if (shared) (split ? shared.sharedFiles : shared.otherFiles).push(file);
  }
  // The sign-in, once: its script, then the signed-in browser saved for the rest.
  let signInOffset = 0;
  let signInHelpers: Helpers | undefined;
  if (signIn && shared) {
    const code = `${signIn.code}\n\n// ---- Saving the signed-in browser for the run ----\nawait page.context().storageState({ path: ${JSON.stringify(shared.authFile)} });`;
    const spec = specSource(job, { id: "sign-in", tcId: signIn.tcId, title: "Sign in once for the run", platform: "WEB", site: signIn.site, code });
    // Its lines map onto the sign-in block of each shared case's code, which
    // starts one line down, under "// ---- Sign in first: … ----".
    signInOffset = linesAbove(spec, SCRIPT_START) - 1;
    signInHelpers = helpersIn(spec, job);
    await writeFile(path.join(dir, SIGN_IN_FILE), spec);
  }
  await writeFile(path.join(dir, "playwright.config.ts"), configSource(job, shared));

  const { broken, fatal } = await setAsideBrokenSpecs(dir, [...fileToItem.keys(), ...(shared ? [SIGN_IN_FILE] : [])]);
  // A sign-in script that does not load: every case sharing it is blocked.
  const signInBroken = broken.get(SIGN_IN_FILE);
  broken.delete(SIGN_IN_FILE);
  for (const [file, message] of broken) {
    const item = fileToItem.get(file)!;
    fileToItem.delete(file);
    await reportItem(item.id, { status: "ERROR", error: renumber(message, offsets.get(item.id) ?? 0, helpersAt.get(item.id)) }).catch((error) =>
      log(`could not report ${item.tcId}: ${(error as Error).message}`),
    );
  }
  // The sign-in script does not load: the cases that needed it are blocked
  // now, and the rest run as usual, without it.
  if (shared && signInBroken) {
    for (const file of shared.sharedFiles) {
      const item = fileToItem.get(file);
      if (!item) continue;
      fileToItem.delete(file);
      await rm(path.join(dir, file), { force: true });
      await reportItem(item.id, { status: "FAILED", error: renumber(signInBroken, signInOffset, signInHelpers) }).catch((error) =>
        log(`could not report ${item.tcId}: ${(error as Error).message}`),
      );
    }
    await writeFile(path.join(dir, "playwright.config.ts"), configSource(job, null));
  }
  if (fatal || fileToItem.size === 0) {
    await api("POST", `/runs/${job.run.id}/finish`, fatal ? { error: fatal } : {});
    log(`${job.run.label} ${fatal ? "could not start" : "had no script that loads"}`);
    await rm(dir, { recursive: true, force: true });
    return;
  }
  await rm(path.join(dir, "report.json"), { force: true });

  let output = "";
  let cancelled = false;
  const child = runPlaywright(dir, { liveToken: job.run.liveToken, askToken: job.run.askToken });
  child.stdout?.on("data", (chunk) => (output = (output + chunk.toString()).slice(-20_000)));
  child.stderr?.on("data", (chunk) => (output = (output + chunk.toString()).slice(-20_000)));

  // A hard ceiling so one hung browser cannot hold the runner forever —
  // pushed back while a script waits for a person to answer ask().
  const workers = job.run.inOrder ? 1 : WORKERS;
  // One more test when the run signs in once, first.
  const ceilingMs = (Math.ceil(job.items.length / workers) + 1 + (shared ? 1 : 0)) * TEST_TIMEOUT_MS + 120_000;
  let deadline = Date.now() + ceilingMs;
  let overtime = false;

  const beat = setInterval(async () => {
    if (Date.now() > deadline && !overtime) {
      overtime = true;
      log(`${job.run.label} exceeded its time — stopping`);
      stop(child);
      return;
    }
    try {
      const { data } = await api<{ cancel: boolean; waitingForAnswer?: boolean }>("POST", `/runs/${job.run.id}/heartbeat`);
      if (data?.waitingForAnswer) deadline = Math.max(deadline, Date.now() + TEST_TIMEOUT_MS);
      if (data?.cancel && !cancelled) {
        cancelled = true;
        log(`cancel requested for ${job.run.label}`);
        stop(child);
      }
    } catch (error) {
      log(`heartbeat failed: ${(error as Error).message}`);
    }
  }, HEARTBEAT_MS);

  await exited(child);
  clearInterval(beat);

  const report = await readReport(dir);

  if (!report) {
    await api("POST", `/runs/${job.run.id}/finish`, {
      error: cancelled ? undefined : `Playwright did not produce a report.\n\n${clean(output).slice(-3_000)}`,
    });
    log(`${job.run.label} ended without a report`);
    await rm(dir, { recursive: true, force: true });
    return;
  }

  const specs = collectSpecs(report.suites);
  const topErrors = report.errors ?? [];

  // How the shared sign-in went: a failed one blocks every case that needed it.
  const signInSpec = shared ? specs.find((s) => path.basename(s.file) === SIGN_IN_FILE) : undefined;
  const signInResult = signInSpec?.tests[0]?.results.at(-1);
  const signInFailure =
    shared && (signInBroken || (signInResult && signInResult.status !== "passed"))
      ? {
          error: renumber(signInBroken ?? itemResult(signInResult!).error ?? "The sign-in script failed.", signInOffset, signInHelpers),
          attachments: signInResult?.attachments ?? [],
        }
      : null;

  for (const [file, item] of fileToItem) {
    const spec = specs.find((s) => path.basename(s.file) === file);
    const results = spec?.tests[0]?.results ?? [];
    const result = results[results.length - 1];
    try {
      if (signInFailure && shared?.sharedFiles.includes(file) && (!result || result.status === "skipped")) {
        // Never started: it was waiting for the sign-in. Its line numbers
        // point into the sign-in block of its own code, as if it had run there.
        await reportItem(item.id, { status: "FAILED", error: signInFailure.error }, signInFailure.attachments);
      } else if (result) {
        const outcome = itemResult(result);
        await reportItem(
          item.id,
          { ...outcome, error: renumber(outcome.error, offsets.get(item.id) ?? 0, helpersAt.get(item.id)) },
          result.attachments,
        );
      } else if (!cancelled) {
        // Never ran: usually a script that does not compile, which Playwright
        // reports at the top level with the file it failed on.
        const own = topErrors.filter((e) => (e.location?.file ?? e.message ?? "").includes(file));
        const message = (own.length ? own : topErrors)
          .map((e) => withoutBrowserLogs(clean(e.message ?? "")))
          .filter(Boolean)
          .join("\n\n");
        await reportItem(item.id, {
          status: "ERROR",
          error: message || "The script did not run. See the run log.",
        });
      }
    } catch (error) {
      log(`could not report ${item.tcId}: ${(error as Error).message}`);
    }
  }

  await api("POST", `/runs/${job.run.id}/finish`, {});
  log(`finished ${job.run.label}${cancelled ? " (cancelled)" : ""}`);
  await rm(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // Finish the current run; the app would otherwise mark it as abandoned.
    log(`${signal} — stopping after the current run`);
    stopping = true;
  });
}

async function main() {
  await mkdir(WORK_DIR, { recursive: true });
  log(
    `${RUNNER_NAME} polling ${APP_URL} (workers ${WORKERS}, test ${TEST_TIMEOUT_MS / 1000} s, checks ${EXPECT_TIMEOUT_MS / 1000} s${HEADED ? ", headed" : ""})`,
  );

  let failures = 0;
  while (!stopping) {
    let job: RunnerJob | null = null;
    try {
      job = (await api<RunnerJob>("POST", "/claim", { runner: RUNNER_NAME })).data;
      if (failures > 0) log("connected to the app again");
      failures = 0;
    } catch (error) {
      failures += 1;
      // Say it once, then quietly keep trying — the app may just be deploying.
      if (failures === 1) log(`cannot reach the app at ${APP_URL}: ${(error as Error).message}`);
      await sleep(Math.min(POLL_MS * failures, 30_000));
      continue;
    }

    if (!job) {
      await sleep(POLL_MS);
      continue;
    }

    try {
      await executeRun(job);
    } catch (error) {
      log(`${job.run.label} failed: ${(error as Error).stack ?? error}`);
      await api("POST", `/runs/${job.run.id}/finish`, {
        error: `The runner failed: ${(error as Error).message}`,
      }).catch(() => undefined);
    }
  }
  log("stopped");
}

void main();
