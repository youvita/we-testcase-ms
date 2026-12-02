import { route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { iaTemplateFor } from "@/services/ia-template.service";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

/** The IA template with the project's name and version filled in. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  const file = await iaTemplateFor(projectId);
  // An ASCII name for old browsers, and the exact one (Khmer, accents) for the rest.
  const ascii = file.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  return new Response(new Uint8Array(file.content), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
