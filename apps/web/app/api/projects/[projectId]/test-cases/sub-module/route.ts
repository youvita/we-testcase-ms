import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { subModuleRenameSchema } from "@/lib/validations";
import { renameSubModule } from "@/services/module.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Renames a sub-folder, or (no `to`) removes it, its cases going back to General. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = subModuleRenameSchema.parse(await readJson(request));
    return ok(await renameSubModule(projectId, body));
  },
);
