import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertScenarioAccess } from "@/lib/project-access";
import { scenarioUpdateSchema } from "@/lib/validations";
import { deleteScenario, updateScenario } from "@/services/scenario.service";

type Ctx = { params: Promise<{ scenarioId: string }> };

/** Rename it, or replace its cases (in this order) and sign-in case. */
export const PATCH = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { scenarioId } = await params;
    await assertScenarioAccess(scenarioId, user);
    return ok(await updateScenario(scenarioId, scenarioUpdateSchema.parse(await readJson(request))));
  },
);

export const DELETE = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (_request, { params, user }) => {
    const { scenarioId } = await params;
    await assertScenarioAccess(scenarioId, user);
    await deleteScenario(scenarioId);
    return ok({ deleted: true });
  },
);
