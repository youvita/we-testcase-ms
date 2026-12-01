import { ROLES } from "@/lib/constants";
import { forbidden, ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { draftReviewSchema } from "@/lib/validations";
import { reviewDrafts } from "@/services/test-case-draft.service";

type Ctx = { params: Promise<{ projectId: string }> };

/**
 * Accept drafts into real test cases, or reject them. Accepting is the QA
 * Lead's sign-off — the case is then ready for PMs to test — so only an
 * Admin may; QA can reject.
 */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = draftReviewSchema.parse(await readJson(request));
    if (body.action === "accept" && user.role !== ROLES.ADMIN) {
      throw forbidden("Only an Admin (the QA Lead) can accept drafts: accepting signs the cases off for PMs.");
    }
    return ok(await reviewDrafts(projectId, user.id, body));
  },
);
