import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { removeIaItem, updateIaItem } from "@/services/ia.service";
import { iaUpdateItemSchema } from "@wetestcase/dto";

type Ctx = { params: Promise<{ projectId: string; code: string }> };

/** Change an item's text in the proposal. Its Item ID, level and parent stay. */
export const PATCH = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (request, { params, user }) => {
  const { projectId, code } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await updateIaItem(projectId, decodeURIComponent(code), iaUpdateItemSchema.parse(await readJson(request))));
});

/** Take an item out of the proposal, with the items under it. */
export const DELETE = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (_request, { params, user }) => {
  const { projectId, code } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await removeIaItem(projectId, decodeURIComponent(code)));
});
