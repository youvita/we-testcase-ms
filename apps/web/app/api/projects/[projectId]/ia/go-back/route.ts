import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { proposeIaGoBack } from "@/services/ia.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** A document version the IA was generated from was undone: propose the IA from before it. */
export const POST = route<Ctx>({ roles: EDITOR_ROLES }, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await proposeIaGoBack(projectId, user.id), 201);
});
