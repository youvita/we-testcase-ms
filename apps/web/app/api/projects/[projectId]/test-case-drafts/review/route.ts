import { EDITOR_ROLES, canAcceptDrafts } from "@/lib/permissions";
import { forbidden, ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { draftReviewSchema } from "@/lib/validations";
import { reviewDrafts } from "@/services/test-case-draft.service";

type Ctx = { params: Promise<{ projectId: string }> };

/**
 * Accept drafts into real test cases, or reject them. Accepting is a
 * sign-off — the case is then ready to test — so only a PO or an Admin may;
 * QA can reject.
 */
export const POST = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = draftReviewSchema.parse(await readJson(request));
    if (body.action === "accept" && !canAcceptDrafts(user.role)) {
      throw forbidden("Only a PO or an Admin can accept drafts: accepting signs the cases off for testing.");
    }
    return ok(await reviewDrafts(projectId, user.id, body));
  },
);
