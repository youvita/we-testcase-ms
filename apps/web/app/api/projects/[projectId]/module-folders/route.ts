import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { moduleFolderSchema } from "@/lib/validations";
import { createModuleFolder } from "@/services/module-folder.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** A new folder in the test case list, to group modules in. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const { name } = moduleFolderSchema.parse(await readJson(request));
    return ok(await createModuleFolder(projectId, name), 201);
  },
);
