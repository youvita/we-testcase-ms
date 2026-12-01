import { route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import {
  buildClientPackage,
  listFilterFromQuery,
  reportEnvironmentParam,
} from "@/services/report.service";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

/**
 * The client package (zip): the UAT checklist and the client acceptance,
 * together. Covers what the test case list shows: its filters pick the cases.
 */
export const GET = route<Ctx>({}, async (request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);

  const listFilter = await listFilterFromQuery(projectId, new URL(request.url).searchParams);
  const { zip, stem } = await buildClientPackage(projectId, {
    environment: reportEnvironmentParam(request),
    filter: listFilter?.filter,
    filterLabels: listFilter?.labels,
    preparedBy: user.name,
  });

  return new Response(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(zip.length),
      "Content-Disposition": `attachment; filename="${stem}-client-package.zip"`,
      "Cache-Control": "no-store",
    },
  });
});
