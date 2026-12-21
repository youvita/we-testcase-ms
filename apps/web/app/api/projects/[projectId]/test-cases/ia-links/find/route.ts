import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { iaLinkFindSchema } from "@/lib/validations";
import { startIaLinking } from "@/services/ai-ia-links.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Start the AI matching each case made before the IA to the IA item it verifies. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const input = iaLinkFindSchema.parse(await readJson(request));
    return ok(await startIaLinking(projectId, user, input), 202);
  },
);
