import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { getIa } from "@/services/ia.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** The project's IA as it stands, the proposal waiting for review, and coverage. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await getIa(projectId));
});
