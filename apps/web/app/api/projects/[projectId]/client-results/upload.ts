import { badRequest } from "@/lib/api";

const MAX_BYTES = 10 * 1024 * 1024;

/** The returned UAT checklist from a multipart upload, under "file". */
export async function checklistUpload(request: Request): Promise<Buffer> {
  const form = await request.formData().catch(() => {
    throw badRequest("Expected a multipart form upload");
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest('No file was provided under the "file" field');
  if (!/\.xlsx$/i.test(file.name)) throw badRequest("Upload the checklist as an .xlsx file");
  if (file.size > MAX_BYTES) throw badRequest("The file is larger than 10 MB");
  return Buffer.from(await file.arrayBuffer());
}
