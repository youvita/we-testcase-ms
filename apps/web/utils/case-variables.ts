import type { Platform, RunVariableGroup, WebSite } from "@wetestcase/dto";

/** A variable a test case is likely to need from its environment, and why. */
export type SuggestedVariable = {
  key: string;
  secret: boolean;
  group: RunVariableGroup | null;
  why: string;
};

/** Names that hold something to keep out of sight. */
const SECRET = /PASSWORD|PASSCODE|SECRET|TOKEN|API_KEY|PIN\b|_PIN|PRIVATE/;

const SIGNS_IN = /\b(sign(?:s|ed|ing)?[\s-]*in|log(?:s|ged|ging)?[\s-]*in|login|credentials?|password)\b/i;
const API_KEY = /\b(api[\s-]*key|access[\s-]*token|bearer|auth(?:orization)?[\s-]*token)\b/i;

/**
 * What a test case needs from the environment it runs against, read from its
 * wording and from the variables the project's scripts already use. Case text
 * is plain words ("the test login ID and password"), never `vars.NAME`, so
 * the words are what tell. Only a suggestion: the person adds the ones that fit.
 */
export function suggestCaseVariables(
  testCase: {
    title: string;
    preconditions: string | null;
    steps: string | null;
    expectedResult: string | null;
    platform: Platform;
    site: WebSite | null;
  },
  /** The code of the project's scripts. */
  scripts: string[] = [],
): SuggestedVariable[] {
  const text = [testCase.title, testCase.preconditions, testCase.steps, testCase.expectedResult]
    .filter(Boolean)
    .join("\n");
  const group: RunVariableGroup =
    testCase.platform === "API" ? "API" : testCase.site === "ADMIN" ? "ADMIN" : "WEB";
  const found = new Map<string, SuggestedVariable>();
  const add = (variable: SuggestedVariable) => {
    if (!found.has(variable.key)) found.set(variable.key, variable);
  };

  if (testCase.platform === "API" && API_KEY.test(text)) {
    add({ key: "API_KEY", secret: true, group: "API", why: "The case calls the API with a key or token." });
  }
  if (SIGNS_IN.test(text)) {
    add({ key: "LOGIN_ID", secret: false, group, why: "The case signs in: the test account's login ID." });
    add({ key: "LOGIN_PASSWORD", secret: true, group, why: "The case signs in: the test account's password." });
  }
  for (const code of scripts) {
    for (const [, key] of code.matchAll(/\bvars\.([A-Z][A-Z0-9_]*)\b/g)) {
      add({ key: key!, secret: SECRET.test(key!), group: null, why: "This project's scripts use it." });
    }
  }
  return [...found.values()];
}
