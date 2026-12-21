import { ROLES } from "@/lib/constants";
import { ok, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { removeIaSourceRequirements } from "@/services/requirement.service";

type Ctx = { params: Promise<{ docId: string }> };

/**
 * Remove the requirements read from a document the IA was generated from
 * afterwards: the IA's items cover them. Only for such a document.
 */
export const DELETE = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await removeIaSourceRequirements(docId));
});
