import { route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { getProject } from "@/services/project.service";
import {
  buildUatChecklist,
  listFilterFromQuery,
  reportEnvironmentParam,
  reportFileSlug,
} from "@/services/report.service";

type Ctx = { params: Promise<{ projectId: string }> };

export const runtime = "nodejs";

/**
 * UAT checklist (Excel) for the client to verify with. Covers what the test
 * case list shows: its filters pick the cases.
 */
export const GET = route<Ctx>({}, async (request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);

  const environment = reportEnvironmentParam(request);
  const project = await getProject(projectId);
  const listFilter = await listFilterFromQuery(projectId, new URL(request.url).searchParams);
  const buffer = await buildUatChecklist(projectId, {
    environment,
    filter: listFilter?.filter,
    filterLabels: listFilter?.labels,
    preparedBy: user.name,
  });
  const filename = `${reportFileSlug(project.name)}${environment ? `-${reportFileSlug(environment)}` : ""}-uat-checklist.xlsx`;

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Length": String(buffer.length),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
});
