import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import {
  applyIaOrganize,
  planIaOrganize,
} from "@/services/case-organize.service";

type Ctx = { params: Promise<{ projectId: string }> };

/** What "Organize by IA" would move. */
export const GET = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (_request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await planIaOrganize(projectId));
  },
);

/** Moves the cases verifying the IA under their IA module and feature. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (_request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    return ok(await applyIaOrganize(projectId));
  },
);
