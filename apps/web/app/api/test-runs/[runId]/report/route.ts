import { route } from "@/lib/api";
import { assertTestRunAccess } from "@/lib/project-access";
import { buildRunSignOffReport } from "@/services/run-report.service";

type Ctx = { params: Promise<{ runId: string }> };

export const runtime = "nodejs";

/** A finished run's sign-off report, as Excel. Readable by every role, like the other reports. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { runId } = await params;
  await assertTestRunAccess(runId, user);

  const { buffer, filename } = await buildRunSignOffReport(runId, { preparedBy: user.name });
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Length": String(buffer.length),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
});
