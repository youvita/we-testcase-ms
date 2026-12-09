import type { ApiCall } from "@wetestcase/dto";

/**
 * An API case's actual result, from the calls its script made: each call's
 * request and response body, as a tester would paste them from Postman.
 *
 * It lands in the case's history and in Excel exports handed to clients, so
 * fields that hold credentials (an access token in a token response, a
 * client_secret in a form body) are hidden. The runner has already masked
 * the environment's secret values.
 */

/** As much as an execution's actual result may hold (it can be edited later). */
export const ACTUAL_RESULT_MAX = 4000;
/** Calls shown; the rest are on the run page. */
const MAX_CALLS = 8;

/** access_token, client_secret, apiKey… — not token_type or expires_in. */
const CREDENTIAL_FIELD = /(token|secret|password|passwd|authori[sz]ation|api[_-]?key|private[_-]?key|credentials?)$/i;
const HIDDEN = "••••••";

/** A JSON value with credential fields hidden, at any depth. */
function hideCredentials(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(hideCredentials);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        CREDENTIAL_FIELD.test(key) && (typeof inner === "string" || typeof inner === "number") ? HIDDEN : hideCredentials(inner),
      ]),
    );
  }
  return value;
}

/**
 * A body as text: JSON with credentials hidden (pretty or on one line), a
 * form body with them hidden, anything else as it came.
 */
export function bodyText(body: string | null, pretty: boolean): string | null {
  if (body === null) return null;
  const text = body.trim();
  if (!text) return null;
  if (/^[[{]/.test(text)) {
    try {
      return JSON.stringify(hideCredentials(JSON.parse(text)), null, pretty ? 2 : undefined);
    } catch {
      // Cut short by the runner, or not JSON after all: hide what can be found.
      return text.replace(/("([^"]*)"\s*:\s*)"[^"]*"/g, (whole, head: string, key: string) =>
        CREDENTIAL_FIELD.test(key) ? `${head}"${HIDDEN}"` : whole,
      );
    }
  }
  if (/^[\w.%-]+=[^\s]*(&[\w.%-]+=[^\s]*)*$/.test(text)) {
    return text
      .split("&")
      .map((pair) => {
        const [key = "", ...rest] = pair.split("=");
        return CREDENTIAL_FIELD.test(decodeURIComponent(key)) ? `${key}=${HIDDEN}` : `${key}=${rest.join("=")}`;
      })
      .join("&");
  }
  return text;
}

/** The URL's path and query: the base URL is the environment's, said elsewhere. */
function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text);

function render(calls: ApiCall[], options: { pretty: boolean; bodyMax: number; more: number }): string {
  const blocks = calls.map((call, index) => {
    const status = call.status === null ? "no response" : `${call.status}${call.statusText ? ` ${call.statusText}` : ""}`;
    const lines = [`${calls.length > 1 ? `${index + 1}. ` : ""}${call.method} ${shortUrl(call.url)} → ${status}`];
    const request = bodyText(call.requestBody, options.pretty);
    const response = bodyText(call.responseBody, options.pretty);
    lines.push(`Request:${request ? `\n${clip(request, options.bodyMax)}` : " (no body)"}`);
    lines.push(`Response:${response ? `\n${clip(response, options.bodyMax)}` : " (no body)"}`);
    return lines.join("\n");
  });
  if (options.more > 0) blocks.push(`… and ${options.more} more call${options.more === 1 ? "" : "s"} on the run page.`);
  return blocks.join("\n\n");
}

/**
 * The calls as an actual result, within `max` characters: bodies pretty
 * when they fit, else on one line, else cut short. Null with no calls.
 */
export function describeApiCalls(calls: ApiCall[], max = ACTUAL_RESULT_MAX): string | null {
  if (calls.length === 0) return null;
  const shown = calls.slice(0, MAX_CALLS);
  const more = calls.length - shown.length;
  const pretty = render(shown, { pretty: true, bodyMax: Infinity, more });
  if (pretty.length <= max) return pretty;
  const compact = render(shown, { pretty: false, bodyMax: Infinity, more });
  if (compact.length <= max) return compact;
  // Share what is left after the call lines between the bodies.
  const overhead = render(shown, { pretty: false, bodyMax: 0, more }).length;
  const bodyMax = Math.max(80, Math.floor((max - overhead) / (shown.length * 2)));
  return clip(render(shown, { pretty: false, bodyMax, more }), max);
}

/**
 * An API case's actual result: the failure in plain words (if it failed),
 * then its calls — within what an actual result may hold.
 */
export function apiActualResult(calls: ApiCall[], failure: string | null): string | null {
  if (!failure) return describeApiCalls(calls);
  const room = ACTUAL_RESULT_MAX - failure.length - 2;
  const described = room > 200 ? describeApiCalls(calls, room) : null;
  return described ? `${failure}\n\n${described}` : failure;
}
