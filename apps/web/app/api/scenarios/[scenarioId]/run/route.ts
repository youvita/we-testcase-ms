import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertScenarioAccess } from "@/lib/project-access";
import { scenarioRunSchema } from "@/lib/validations";
import { runScenario } from "@/services/scenario.service";

type Ctx = { params: Promise<{ scenarioId: string }> };

/** Start the scenario against the chosen environment, or the project's default. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { scenarioId } = await params;
    await assertScenarioAccess(scenarioId, user);
    const body = scenarioRunSchema.parse(await readJson(request));
    return ok(await runScenario(scenarioId, user.id, body), 201);
  },
);
