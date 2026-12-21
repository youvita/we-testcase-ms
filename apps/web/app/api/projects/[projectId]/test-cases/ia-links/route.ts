import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { iaLinkSaveSchema } from "@/lib/validations";
import { getIaLinkState, saveIaLinks } from "@/services/ai-ia-links.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** "Link to IA": cases verifying no IA item, and the AI's matches to review. */
export const GET = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (_request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await getIaLinkState(projectId));
  },
);

/** Save the matches QA kept, as links to the IA's requirements. Only adds links. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const input = iaLinkSaveSchema.parse(await readJson(request));
    return ok(await saveIaLinks(projectId, input));
  },
);
