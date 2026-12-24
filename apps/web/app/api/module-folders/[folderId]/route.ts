import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertModuleFolderAccess } from "@/lib/project-access";
import { moduleFolderSchema } from "@/lib/validations";
import { deleteModuleFolder, renameModuleFolder } from "@/services/module-folder.service";

type Ctx = { params: Promise<{ folderId: string }> };

/** Renames a folder. */
export const PATCH = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { folderId } = await params;
    await assertModuleFolderAccess(folderId, user);
    const { name } = moduleFolderSchema.parse(await readJson(request));
    return ok(await renameModuleFolder(folderId, name));
  },
);

/** Deletes a folder; its modules and their test cases stay, in no folder. */
export const DELETE = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (_request, { params, user }) => {
    const { folderId } = await params;
    await assertModuleFolderAccess(folderId, user);
    await deleteModuleFolder(folderId);
    return ok({ deleted: true });
  },
);
