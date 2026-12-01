import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { previewClientResults } from "@/services/client-results.service";

import { checklistUpload } from "../upload";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

/** What importing a returned UAT checklist would record, without writing. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await previewClientResults(projectId, await checklistUpload(request)));
  },
);
