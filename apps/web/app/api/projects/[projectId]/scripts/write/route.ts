import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { scriptWritingBatchSchema } from "@/lib/validations";
import { startScriptWritingBatch } from "@/services/ai-scripts.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Have Claude write scripts for several cases, one after another. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = scriptWritingBatchSchema.parse(await readJson(request));
    return ok(await startScriptWritingBatch(projectId, user, body), 202);
  },
);
