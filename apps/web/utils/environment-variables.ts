import type { RunEnvironmentDto, RunVariableGroup } from "@wetestcase/dto";

/**
 * Variables other environments have and this one lacks — what a script run
 * here would read as missing.
 */
export function missingVariables(
  own: { key: string }[],
  others: RunEnvironmentDto[],
): { key: string; secret: boolean; group: RunVariableGroup | null; from: string }[] {
  const have = new Set(own.map((v) => v.key));
  const missing = new Map<string, { key: string; secret: boolean; group: RunVariableGroup | null; from: string }>();
  for (const env of others) {
    for (const v of env.variables) {
      if (!have.has(v.key) && !missing.has(v.key)) {
        missing.set(v.key, { key: v.key, secret: v.secret, group: v.group, from: env.name });
      }
    }
  }
  return [...missing.values()];
}
