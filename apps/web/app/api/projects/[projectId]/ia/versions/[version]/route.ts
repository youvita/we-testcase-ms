import { badRequest, ok, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { getIaVersion } from "@/services/ia.service";

type Ctx = { params: Promise<{ projectId: string; version: string }> };

/** One applied version: its items, and what it changed. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId, version } = await params;
  await assertProjectAccess(projectId, user);
  const number = Number(version);
  if (!Number.isInteger(number) || number < 1) throw badRequest("version must be a whole number");
  return ok(await getIaVersion(projectId, number));
});
