import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { iaUndoEffect, undoDocVersion } from "@/services/ia.service";
import { assertUploadedDoc } from "@/services/requirement.service";

type Ctx = { params: Promise<{ docId: string }> };

/** What undoing the latest version means for the IA, to say so before it is undone. */
export const GET = route<Ctx>({ roles: EDITOR_ROLES }, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await iaUndoEffect(docId));
});

/** Undo the latest version: back to the text and requirements before it. */
export const DELETE = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (_request, { params, user }) => {
    const { docId } = await params;
    await assertRequirementDocAccess(docId, user);
    await assertUploadedDoc(docId);
    return ok(await undoDocVersion(docId, user.id));
  },
);
