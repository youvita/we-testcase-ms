import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { removeIaSourceRequirements } from "@/services/requirement.service";

type Ctx = { params: Promise<{ docId: string }> };

/**
 * Remove the requirements read from a document the IA was generated from
 * afterwards: the IA's items cover them. Only for such a document.
 */
export const DELETE = route<Ctx>({ roles: EDITOR_ROLES }, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await removeIaSourceRequirements(docId));
});
