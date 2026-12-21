import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertModuleAccess } from "@/lib/project-access";
import { moduleRenameSchema } from "@/lib/validations";
import { renameModule } from "@/services/module.service";

type Ctx = { params: Promise<{ moduleId: string }> };

/** Renames a folder; its description and place in the order stay. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { moduleId } = await params;
    await assertModuleAccess(moduleId, user);
    const { name } = moduleRenameSchema.parse(await readJson(request));
    return ok(await renameModule(moduleId, name));
  },
);
