import { PO_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertCommentAccess } from "@/lib/project-access";
import { commentSchema } from "@/lib/validations";
import { answerQuestion } from "@/services/clarification.service";
import { notifyMentions } from "@/services/mention.service";
import { telegramCommentPosted } from "@/services/telegram.service";

type Ctx = { params: Promise<{ commentId: string }> };

/**
 * The PO answers a question on a case — in a project they can open.
 */
export const POST = route<Ctx>({ roles: PO_ROLES }, async (request, { params, user }) => {
  const { commentId } = await params;
  await assertCommentAccess(commentId, user);
  const { body } = commentSchema.parse(await readJson(request));
  const answer = await answerQuestion(commentId, user, body);
  await notifyMentions(answer.id);
  telegramCommentPosted(answer.id);
  return ok(answer, 201);
});
