import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { discardIaProposal } from "@/services/ia.service";

type Ctx = { params: Promise<{ projectId: string; versionId: string }> };

/** Discard the proposal: the IA stays as it is. */
export const DELETE = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (_request, { params, user }) => {
  const { projectId, versionId } = await params;
  await assertProjectAccess(projectId, user);
  await discardIaProposal(projectId, versionId);
  return ok({ discarded: true });
});
