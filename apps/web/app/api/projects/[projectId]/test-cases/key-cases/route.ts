import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { keyCaseSaveSchema } from "@/lib/validations";
import { getKeyCaseState, saveKeyCases } from "@/services/ai-key-cases.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** How many cases are key or unlabelled, and the AI's suggestions to review. */
export const GET = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (_request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await getKeyCaseState(projectId));
  },
);

/** Save the suggestions QA kept. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const input = keyCaseSaveSchema.parse(await readJson(request));
    return ok(await saveKeyCases(projectId, input));
  },
);
