import { badRequest, notFound, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { getIa, getIaVersion } from "@/services/ia.service";
import { iaWorkbookFor } from "@/services/ia-template.service";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

/**
 * The IA as the filled-in IA template: as it stands, `?version=N` for an
 * earlier version, or `?version=proposal` for the one waiting for review.
 */
export const GET = route<Ctx>({}, async (request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  const which = new URL(request.url).searchParams.get("version");

  let version;
  if (which === "proposal" || !which) {
    const ia = await getIa(projectId);
    version = which ? ia.proposal : ia.current;
  } else {
    const number = Number(which);
    if (!Number.isInteger(number) || number < 1) throw badRequest('version must be a whole number or "proposal"');
    version = await getIaVersion(projectId, number);
  }
  if (!version) throw notFound(which === "proposal" ? "Proposed IA" : "IA");

  const file = await iaWorkbookFor(projectId, version);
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
