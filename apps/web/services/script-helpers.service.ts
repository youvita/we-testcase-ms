import { badRequest } from "@/lib/api";
import { prisma } from "@/lib/prisma";

/**
 * A project's shared helpers: code the runner puts before every automation
 * script in the project, in the same test body (apps/runner specSource). A
 * helper an API needs everywhere — encrypting the body, getting a token —
 * lives here once instead of in a copy per script, and the AI is told to call
 * it rather than write its own.
 */

export const MAX_HELPERS_CHARS = 50_000;

export type ScriptHelpers = { code: string; updatedAt: string | null };

export async function getScriptHelpers(projectId: string): Promise<ScriptHelpers> {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { scriptHelpers: true, scriptHelpersUpdatedAt: true },
  });
  return { code: project.scriptHelpers ?? "", updatedAt: project.scriptHelpersUpdatedAt?.toISOString() ?? null };
}

/** The helpers' code, or "" when the project has none. */
export async function scriptHelpersCode(projectId: string): Promise<string> {
  return (await getScriptHelpers(projectId)).code.trim();
}

export async function saveScriptHelpers(projectId: string, code: string): Promise<ScriptHelpers> {
  const trimmed = code.trim();
  if (trimmed.length > MAX_HELPERS_CHARS) {
    throw badRequest(`Shared helpers can be at most ${MAX_HELPERS_CHARS.toLocaleString("en")} characters.`);
  }
  assertNoModuleStatements(trimmed);
  const project = await prisma.project.update({
    where: { id: projectId },
    data: { scriptHelpers: trimmed || null, scriptHelpersUpdatedAt: new Date() },
    select: { scriptHelpers: true, scriptHelpersUpdatedAt: true },
  });
  return { code: project.scriptHelpers ?? "", updatedAt: project.scriptHelpersUpdatedAt?.toISOString() ?? null };
}

/**
 * The helpers run inside each test, where `import` and `export` cannot
 * stand. Said on save, with what to write instead, rather than as a syntax
 * error in every case at the next run.
 */
function assertNoModuleStatements(code: string) {
  const lines = code.split("\n");
  const index = lines.findIndex((line) => /^\s*(import\s+[\w*{]|import\s*["']|export\s)/.test(line));
  if (index === -1) return;
  const line = lines[index]!.trim();
  throw badRequest(
    line.startsWith("export")
      ? `Line ${index + 1}: drop "export" — every helper is already available to the scripts as it is.`
      : `Line ${index + 1}: helpers run inside each test, where "import" cannot stand. Load a module with await instead, e.g. const crypto = await import("node:crypto");`,
  );
}
