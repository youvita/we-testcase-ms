import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { listIaVersions } from "@/services/ia.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** The IA's applied versions, newest first. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await listIaVersions(projectId));
});
