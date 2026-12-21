import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { applyIaProposal } from "@/services/ia.service";
import { iaApplySchema } from "@wetestcase/dto";

type Ctx = { params: Promise<{ projectId: string; versionId: string }> };

/** Apply the proposal, less the changes rejected: the next IA version, and its requirements. */
export const POST = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (request, { params, user }) => {
  const { projectId, versionId } = await params;
  await assertProjectAccess(projectId, user);
  const input = iaApplySchema.parse(await readJson(request));
  return ok(await applyIaProposal(projectId, versionId, user.id, input));
});
