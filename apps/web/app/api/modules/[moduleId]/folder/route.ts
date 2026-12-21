import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertModuleAccess } from "@/lib/project-access";
import { moduleFolderAssignSchema } from "@/lib/validations";
import { setModuleFolder } from "@/services/module-folder.service";

type Ctx = { params: Promise<{ moduleId: string }> };

/** Puts a module in a folder of its project, or (folderId null) in none. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { moduleId } = await params;
    await assertModuleAccess(moduleId, user);
    const { folderId } = moduleFolderAssignSchema.parse(await readJson(request));
    return ok(await setModuleFolder(moduleId, folderId));
  },
);
