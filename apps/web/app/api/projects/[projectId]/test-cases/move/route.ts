import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { testCaseMoveSchema } from "@/lib/validations";
import { moveTestCases } from "@/services/test-case.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Bulk move to a module (an existing one, or a new one by name) and sub-module. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = testCaseMoveSchema.parse(await readJson(request));
    return ok(await moveTestCases(projectId, body));
  },
);
