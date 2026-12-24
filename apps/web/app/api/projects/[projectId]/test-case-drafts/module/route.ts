import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { draftModuleSchema } from "@/lib/validations";
import { setDraftsModule } from "@/services/test-case-draft.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Put these drafts in one module — renaming a module's group before accepting. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = draftModuleSchema.parse(await readJson(request));
    return ok(await setDraftsModule(projectId, body.ids, body.moduleName));
  },
);
