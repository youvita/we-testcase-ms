import {
  RUN_ENVIRONMENT_FILE_TYPE,
  runEnvironmentFileSchema,
  type RunEnvironmentDto,
  type RunEnvironmentFile,
  type RunEnvironmentFileOutput,
} from "@wetestcase/dto";

/** A project's environments as a backup file. A secret's value is null; the server adds them encrypted (exportRunEnvironments). */
export function environmentsFile(environments: RunEnvironmentDto[]): RunEnvironmentFile {
  return {
    type: RUN_ENVIRONMENT_FILE_TYPE,
    version: 1,
    defaultEnvironmentName: environments.find((env) => env.isDefault)?.name ?? null,
    environments: environments.map((env) => ({
      name: env.name,
      webBaseUrl: env.webBaseUrl,
      startPath: env.startPath,
      adminBaseUrl: env.adminBaseUrl,
      adminStartPath: env.adminStartPath,
      apiBaseUrl: env.apiBaseUrl,
      variables: env.variables.map((v) => ({
        key: v.key,
        value: v.secret ? null : v.value,
        secret: v.secret,
        group: v.group,
      })),
    })),
  };
}

/** "WeLoans 365" → "WeLoans-365-environments-2026-12-23.json". */
export function environmentsFileName(projectName: string, now = new Date()): string {
  const name = projectName.replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "project";
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  return `${name}-environments-${day}.json`;
}

/** Read the file's text; throws with a message to show when it cannot be imported. */
export function readEnvironmentsFile(text: string): RunEnvironmentFileOutput {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This is not an environments file exported from WeTestCase");
  }
  const parsed = runEnvironmentFileSchema.safeParse(data);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const at = issue?.path[0] === "environments" && typeof issue.path[1] === "number" ? issue.path[1] : null;
  const message = issue?.message ?? "This file cannot be read";
  throw new Error(at === null ? message : `Environment ${at + 1} in the file: ${message}`);
}
