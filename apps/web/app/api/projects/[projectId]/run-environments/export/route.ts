import { runEnvironmentExportSchema } from "@wetestcase/dto";

import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { exportRunEnvironments } from "@/services/run-environment.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** The environments as a file, secrets encrypted. POST, to keep the password out of URLs and logs. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const { password } = runEnvironmentExportSchema.parse(await readJson(request));
    return ok(await exportRunEnvironments(projectId, password));
  },
);
