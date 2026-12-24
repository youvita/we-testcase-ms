import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { impactDecisionSchema } from "@/lib/validations";
import { decideImpact } from "@/services/ai-impact.service";

type Ctx = { params: Promise<{ docId: string }> };

/** Accept (and apply) or skip suggestions of the latest check. */
export const POST = route<Ctx>({ roles: EDITOR_ROLES }, async (request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  const input = impactDecisionSchema.parse(await readJson(request));
  return ok(await decideImpact(docId, user, input));
});
