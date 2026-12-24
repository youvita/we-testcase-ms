import { runEnvironmentImportSchema } from "@wetestcase/dto";

import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { importRunEnvironments } from "@/services/run-environment.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** Add the environments of a file exported from this or another project. */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = runEnvironmentImportSchema.parse(await readJson(request));
    return ok(await importRunEnvironments(projectId, body), 201);
  },
);
