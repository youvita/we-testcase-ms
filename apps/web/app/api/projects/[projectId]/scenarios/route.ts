import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { scenarioCreateSchema } from "@/lib/validations";
import { createScenario, listScenarios } from "@/services/scenario.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** The project's scenarios, each with its cases in run order. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await listScenarios(projectId));
});

/** A new, empty scenario. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await createScenario(projectId, scenarioCreateSchema.parse(await readJson(request))), 201);
  },
);
