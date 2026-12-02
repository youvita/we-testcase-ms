import { ROLES } from "@/lib/constants";
import { ok, readJson, route } from "@/lib/api";
import { assertProjectAccess } from "@/lib/project-access";
import { newTestCaseDraftSchema } from "@/lib/validations";
import { createAssistantDraft, listPendingDrafts } from "@/services/test-case-draft.service";

type Ctx = { params: Promise<{ projectId: string }> };

export const GET = route<Ctx>({}, async (_request, { params, user }) => {
  const { projectId } = await params;
  await assertProjectAccess(projectId, user);
  return ok(await listPendingDrafts(projectId));
});

/** A test case Ask AI wrote: it waits in Review drafts until QA accepts it. */
export const POST = route<Ctx>(
  { roles: [ROLES.ADMIN, ROLES.QA] },
  async (request, { params, user }) => {
    const { projectId } = await params;
    await assertProjectAccess(projectId, user);
    const body = newTestCaseDraftSchema.parse(await readJson(request));
    return ok(await createAssistantDraft(projectId, user.id, body), 201);
  },
);
