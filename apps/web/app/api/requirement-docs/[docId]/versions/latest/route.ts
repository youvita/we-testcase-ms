import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { assertUploadedDoc, undoLatestDocVersion } from "@/services/requirement.service";

type Ctx = { params: Promise<{ docId: string }> };

/** Undo the latest version: back to the text and requirements before it. */
export const DELETE = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (_request, { params, user }) => {
    const { docId } = await params;
    await assertRequirementDocAccess(docId, user);
    await assertUploadedDoc(docId);
    return ok(await undoLatestDocVersion(docId));
  },
);
