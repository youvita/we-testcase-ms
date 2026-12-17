import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { startIaDraft } from "@/services/ai-ia.service";
import { iaDraftSchema } from "@wetestcase/dto";

type Ctx = { params: Promise<{ projectId: string }> };

/** Have the AI draft the IA from the chosen documents. Returns the job; its result is a proposal. */
export const POST = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  const input = iaDraftSchema.parse(await readJson(request));
  return ok(await startIaDraft(projectId, user, input), 202);
});
