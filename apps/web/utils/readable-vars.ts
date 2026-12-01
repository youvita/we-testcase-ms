/** Kept upper-case when a variable name is read out: "LOGIN_ID" → "Login ID". */
const ACRONYMS = new Set(["ID", "OTP", "PIN", "URL", "API", "SMS", "QR", "KYC", "UAT", "PRO", "SIT"]);

/** "LOGIN_PASSWORD" → "Login Password". */
function variableLabel(key: string) {
  return key
    .split("_")
    .filter(Boolean)
    .map((word) =>
      ACRONYMS.has(word.toUpperCase()) ? word.toUpperCase() : word[0]!.toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(" ");
}

/**
 * A case's text for people to read: environment variables written the way
 * scripts use them ("vars.LOGIN_ID") become plain words ("Login ID"). For
 * display and client documents only — the stored text, the edit form and the
 * re-importable Excel keep the variable as written.
 */
export function readableVars<T extends string | null | undefined>(text: T): T {
  if (!text) return text;
  return text.replace(/\bvars\.([A-Za-z_][A-Za-z0-9_]*)/g, (_, key: string) => variableLabel(key)) as T;
}
