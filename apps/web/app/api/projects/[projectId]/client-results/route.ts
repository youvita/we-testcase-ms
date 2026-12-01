import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { importClientResults } from "@/services/client-results.service";

import { checklistUpload } from "./upload";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

/** Record the results on a UAT checklist the client returned. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await importClientResults(projectId, user.id, await checklistUpload(request)), 201);
  },
);
