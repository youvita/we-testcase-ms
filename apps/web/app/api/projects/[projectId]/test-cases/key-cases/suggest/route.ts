import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { keyCaseSuggestSchema } from "@/lib/validations";
import { startKeyCaseSuggestion } from "@/services/ai-key-cases.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Start the AI labelling cases and suggesting the key ones. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const input = keyCaseSuggestSchema.parse(await readJson(request));
    return ok(await startKeyCaseSuggestion(projectId, user, input), 202);
  },
);
