import { ROLES } from "@/lib/constants";
import { badRequest, ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { importIaWorkbook } from "@/services/ia-template.service";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

const MAX_BYTES = 20 * 1024 * 1024;

/** A filled-in IA template (multipart, under `file`), as a proposal to review. */
export const POST = route<Ctx>({ roles: [ROLES.ADMIN, ROLES.QA] }, async (request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  const form = await request.formData().catch(() => {
    throw badRequest("Expected a multipart form upload");
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest('No file was provided under the "file" field');
  if (file.size > MAX_BYTES) throw badRequest("The file is larger than 20 MB");
  if (!/\.xlsx$/i.test(file.name)) throw badRequest("Upload the IA template as an .xlsx file");
  return ok(
    await importIaWorkbook(projectId, user.id, { fileName: file.name, content: Buffer.from(await file.arrayBuffer()) }),
    201,
  );
});
