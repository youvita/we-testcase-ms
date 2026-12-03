/**
 * A Postman environment export (or a collection's variables) read into an
 * environment's API variables: names in UPPER_SNAKE_CASE as scripts read
 * them (`vars.NAME`), secrets kept secret, and a base URL where one stands
 * out. Read in the browser; nothing is saved until the form is.
 */

export type ImportedVariable = { key: string; value: string; secret: boolean };

export type PostmanImport = {
  /** The export's own name, e.g. "UAT Webill QR Linkage". */
  name: string | null;
  variables: ImportedVariable[];
  /** The URL the others start with, offered as the API base URL. */
  baseUrl: string | null;
  /** Left out, and why. */
  skipped: { name: string; reason: SkipReason }[];
};

export type SkipReason = "empty" | "expired" | "off";

/** What was left out, counted: "5 empty, 1 expired token". */
export function skippedSummary(skipped: PostmanImport["skipped"]): string {
  const words: Record<SkipReason, [string, string]> = {
    empty: ["empty", "empty"],
    expired: ["expired token", "expired tokens"],
    off: ["turned off", "turned off"],
  };
  return (Object.keys(words) as SkipReason[])
    .map((reason) => {
      const count = skipped.filter((s) => s.reason === reason).length;
      return count ? `${count} ${words[reason][count === 1 ? 0 : 1]}` : null;
    })
    .filter(Boolean)
    .join(", ");
}

/** Names that hold credentials, kept secret even when Postman calls them "default". */
const SECRET_NAME = /token|secret|password|passwd|pwd|authori[sz]ation|api[_-]?key|private|credential|signature/i;

/** "billing_service_qr_url" / "billingServiceQrUrl" → "BILLING_SERVICE_QR_URL". */
export function toVariableKey(name: string): string {
  const key = name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase()
    .slice(0, 60);
  return /^[0-9]/.test(key) ? `_${key}`.slice(0, 60) : key;
}

/** When a JWT expired, or null for a value that is not one. */
function jwtExpiry(value: string): Date | null {
  const parts = value.split(".");
  if (parts.length !== 3 || !parts[0]?.startsWith("eyJ")) return null;
  try {
    const json = atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(parts[1]!.length / 4) * 4, "="));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" ? new Date(exp * 1000) : null;
  } catch {
    return null;
  }
}

const isUrl = (value: string) => /^https?:\/\/[^\s]+$/i.test(value);
const trimSlash = (url: string) => url.replace(/\/+$/, "");

/**
 * The base URL among the values: the one most others start with (the
 * shortest of those), or the only URL there is.
 */
function pickBaseUrl(values: string[]): string | null {
  const urls = [...new Set(values.filter(isUrl).map(trimSlash))];
  if (urls.length === 0) return null;
  const score = (url: string) => urls.filter((other) => other !== url && other.startsWith(`${url}/`)).length;
  const best = [...urls].sort((a, b) => score(b) - score(a) || a.length - b.length)[0]!;
  return urls.length === 1 || score(best) > 0 ? best : null;
}

type PostmanValue = { key?: unknown; value?: unknown; type?: unknown; enabled?: unknown; disabled?: unknown };

/** Read the file's text; throws with a message to show when it is not a Postman export. */
export function readPostmanEnvironment(text: string, now = new Date()): PostmanImport {
  let data: { name?: unknown; values?: unknown; variable?: unknown; info?: { name?: unknown } };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new Error("Not a Postman file");
  }
  // An environment (or globals) has "values"; a collection has "variable".
  const entries = Array.isArray(data.values) ? data.values : Array.isArray(data.variable) ? data.variable : null;
  if (!entries) throw new Error("No variables in this file");

  const variables: ImportedVariable[] = [];
  const skipped: PostmanImport["skipped"] = [];
  const seen = new Set<string>();
  for (const entry of entries as PostmanValue[]) {
    const name = typeof entry.key === "string" ? entry.key : "";
    if (!name.trim()) continue;
    const value = typeof entry.value === "string" ? entry.value : entry.value == null ? "" : String(entry.value);
    if (entry.enabled === false || entry.disabled === true) {
      skipped.push({ name, reason: "off" });
      continue;
    }
    if (!value.trim()) {
      skipped.push({ name, reason: "empty" });
      continue;
    }
    const expiry = jwtExpiry(value.trim());
    if (expiry && expiry < now) {
      skipped.push({ name, reason: "expired" });
      continue;
    }
    const key = toVariableKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    variables.push({ key, value: value.trim().slice(0, 4000), secret: entry.type === "secret" || SECRET_NAME.test(name) });
  }

  const name = typeof data.name === "string" ? data.name : typeof data.info?.name === "string" ? data.info.name : null;
  return { name, variables, baseUrl: pickBaseUrl(variables.filter((v) => !v.secret).map((v) => v.value)), skipped };
}
