import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertModuleFolderAccess } from "@/lib/project-access";
import { moduleFolderMoveSchema } from "@/lib/validations";
import { moveModuleFolder } from "@/services/module-folder.service";

type Ctx = { params: Promise<{ folderId: string }> };

/** Moves a folder up or down in the panel's order. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { folderId } = await params;
    await assertModuleFolderAccess(folderId, user);
    const { position } = moduleFolderMoveSchema.parse(await readJson(request));
    await moveModuleFolder(folderId, position);
    return ok({ moved: true });
  },
);
