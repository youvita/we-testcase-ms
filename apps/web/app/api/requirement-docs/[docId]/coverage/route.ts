import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { coverageCheckSchema } from "@/lib/validations";
import { getDocCoverage, startCoverageCheck } from "@/services/ai-coverage.service";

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
