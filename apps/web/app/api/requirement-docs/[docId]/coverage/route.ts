import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { coverageCheckSchema, coverageDecisionSchema } from "@/lib/validations";
import { decideCoverage, getDocCoverage, startCoverageCheck } from "@/services/ai-coverage.service";

type Ctx = { params: Promise<{ docId: string }> };

/** The points of the document and the test cases that check each, as last checked. */
export const GET = route<Ctx>({ roles: EDITOR_ROLES }, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await getDocCoverage(docId));
});

/** Start matching the document with every test case. Returns the job to poll. */
export const POST = route<Ctx>({ roles: EDITOR_ROLES }, async (request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  const input = coverageCheckSchema.parse(await readJson(request));
  return ok(await startCoverageCheck(docId, user, input), 202);
});

/** A person's own answer for one point: link a test case, not needed, or undo. Returns the coverage as it is then. */
export const PATCH = route<Ctx>({ roles: EDITOR_ROLES }, async (request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  const input = coverageDecisionSchema.parse(await readJson(request));
  return ok(await decideCoverage(docId, user, input));
});
