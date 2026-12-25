import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { caseLabelsSchema } from "@/lib/validations";
import { setCaseLabels } from "@/services/test-case.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Label cases positive or negative, or make them key cases or not. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const input = caseLabelsSchema.parse(await readJson(request));
    return ok(await setCaseLabels(projectId, input));
  },
);
