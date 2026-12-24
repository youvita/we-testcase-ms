import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { moveIaItem } from "@/services/ia.service";
import { iaMoveItemSchema } from "@wetestcase/dto";

type Ctx = { params: Promise<{ projectId: string; code: string }> };

/** Move an item among its siblings in the proposal, with the items under it. */
export const POST = route<Ctx>({ roles: EDITOR_ROLES }, async (request, { params, user }) => {
  const { projectId, code } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await moveIaItem(projectId, decodeURIComponent(code), iaMoveItemSchema.parse(await readJson(request))));
});
