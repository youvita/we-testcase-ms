import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, route } from "@/lib/api";
import { assertTestRunAccess } from "@/lib/project-access";
import { cancelTestRun } from "@/services/test-run.service";

type Ctx = { params: Promise<{ runId: string }> };

export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (_request, { params, user }) => {
    const { runId } = await params;
    await assertTestRunAccess(runId, user);
    await cancelTestRun(runId);
    return ok({ cancelled: true });
  },
);
