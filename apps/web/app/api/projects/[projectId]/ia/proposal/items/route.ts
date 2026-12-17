import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { addIaItem } from "@/services/ia.service";
import { iaAddItemSchema } from "@wetestcase/dto";

type Ctx = { params: Promise<{ projectId: string }> };

/** Add an item to the proposal: the last child of `parentCode`, or a new module. */
export const POST = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await addIaItem(projectId, iaAddItemSchema.parse(await readJson(request))), 201);
});
