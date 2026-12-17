import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { isMultipart, readDocumentUpload } from "@/lib/document-upload";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { requirementDocVersionTextSchema } from "@/lib/validations";
import { addRequirementDocVersion, assertUploadedDoc, listRequirementDocVersions } from "@/services/requirement.service";
import { pastedDocumentText } from "@/utils/document-text";

type Ctx = { params: Promise<{ docId: string }> };

/** PDF and Word parsing need Node, not the edge runtime. */
export const runtime = "nodejs";

/** Its versions, newest first, with who uploaded each and when. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await listRequirementDocVersions(docId));
});

/**
 * Upload a newer version of the document: a file as multipart form data
 * (`file`), or pasted text as JSON. Reading it — and comparing its
 * requirements with the earlier version's — is the separate extract call.
 */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { docId } = await params;
    await assertRequirementDocAccess(docId, user);
    await assertUploadedDoc(docId);

    if (!isMultipart(request)) {
      const body = requirementDocVersionTextSchema.parse(await readJson(request));
      return ok(
        await addRequirementDocVersion(docId, user.id, {
          fileName: null,
          content: pastedDocumentText(body.content),
        }),
        201,
      );
    }

    const { fileName, content } = await readDocumentUpload(request);
    return ok(await addRequirementDocVersion(docId, user.id, { fileName, content }), 201);
  },
);
