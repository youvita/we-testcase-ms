import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { iaRenameSchema } from "@/lib/validations";
import { applyIaRename, planIaRename } from "@/services/ia-rename.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Which cases "Rename to IA codes" would rename, and to what. */
export const GET = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (_request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await planIaRename(projectId));
  },
);

/** Give the chosen cases their IA item's TC ID; each keeps its old one as a former ID. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const { testCaseIds } = iaRenameSchema.parse(await readJson(request));
    return ok(await applyIaRename(projectId, testCaseIds));
  },
);
