import { z } from "zod";

import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { getScriptHelpers, MAX_HELPERS_CHARS, saveScriptHelpers } from "@/services/script-helpers.service";

type Ctx = { params: Promise<{ projectId: string }> };

const helpersSchema = z.object({ code: z.string().max(MAX_HELPERS_CHARS + 1_000) });

/** The project's shared helpers: code put before every automation script. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await getScriptHelpers(projectId));
});

/** Replace them. Same roles as editing a script. */
export const PUT = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const { code } = helpersSchema.parse(await readJson(request));
    return ok(await saveScriptHelpers(projectId, code));
  },
);
