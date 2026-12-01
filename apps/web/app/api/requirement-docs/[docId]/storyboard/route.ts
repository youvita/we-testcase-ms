import { ok, route } from "@/lib/api";
import { assertRequirementDocAccess } from "@/lib/project-access";
import { getStoryboard } from "@/services/storyboard.service";

type Ctx = { params: Promise<{ docId: string }> };

/** An IA document's screens as a storyboard, with each item's test results. */
export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { docId } = await params;
  await assertRequirementDocAccess(docId, user);
  return ok(await getStoryboard(docId));
});
