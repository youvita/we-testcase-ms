import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertModuleAccess } from "@/lib/project-access";
import { moduleSchema } from "@/lib/validations";
import { deleteModule, updateModule } from "@/services/module.service";

type Ctx = { params: Promise<{ moduleId: string }> };

export const PATCH = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { moduleId } = await params;
    await assertModuleAccess(moduleId, user);
    const body = moduleSchema.parse(await readJson(request));
    return ok(await updateModule(moduleId, body));
  },
);

export const DELETE = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { moduleId } = await params;
    await assertModuleAccess(moduleId, user);
    // ?onlyIfEmpty=1: the folder panel, which never deletes test cases.
    const onlyIfEmpty = new URL(request.url).searchParams.get("onlyIfEmpty") === "1";
    await deleteModule(moduleId, { onlyIfEmpty });
    return ok({ deleted: true });
  },
);
