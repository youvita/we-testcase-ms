import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { impactCheckSchema } from "@/lib/validations";
import { getDocImpact, startImpactCheck } from "@/services/ai-impact.service";

type Ctx = { params: Promise<{ docId: string }> };

/** What the document changes about the project's test cases, as last checked. */
export const GET = route<Ctx>({ roles: EDITOR_ROLES }, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await getDocImpact(docId));
});

/** Start checking the document against every test case. Returns the job to poll. */
export const POST = route<Ctx>({ roles: EDITOR_ROLES }, async (request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  const input = impactCheckSchema.parse(await readJson(request));
  return ok(await startImpactCheck(docId, user, input), 202);
});
