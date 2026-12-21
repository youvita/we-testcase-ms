import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertModuleAccess } from "@/lib/project-access";
import { moduleMergeSchema } from "@/lib/validations";
import { mergeModule } from "@/services/module.service";

type Ctx = { params: Promise<{ moduleId: string }> };

/** Moves the module's cases into another of the project's modules, then removes it. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { moduleId } = await params;
    await assertModuleAccess(moduleId, user);
    const { targetModuleId } = moduleMergeSchema.parse(await readJson(request));
    return ok(await mergeModule(moduleId, targetModuleId));
  },
);
