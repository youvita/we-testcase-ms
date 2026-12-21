import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { startIaEdit } from "@/services/ia.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Edit the IA by hand: the proposal waiting, or a new one copied from the IA as it stands. */
export const POST = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await startIaEdit(projectId, user.id));
});
