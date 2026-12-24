import { caseOpenQuestionsSchema } from "@wetestcase/dto";

import { EDITOR_ROLES } from "@/lib/permissions";
import { ok, readJson, route } from "@/lib/api";
import { assertTestCaseAccess } from "@/lib/project-access";
import { setCaseQuestions } from "@/services/case-questions.service";

type Ctx = { params: Promise<{ testCaseId: string }> };

/**
 * Edit a case's open questions — kept on the requirements it verifies, or on
 * the case when it verifies none. QA and the PO keep them.
 */
export const PATCH = route<Ctx>(
  { roles: EDITOR_ROLES },
  async (request, { params, user }) => {
    const { testCaseId } = await params;
    await assertTestCaseAccess(testCaseId, user);
    const { openQuestions } = caseOpenQuestionsSchema.parse(await readJson(request));
    return ok(await setCaseQuestions(testCaseId, openQuestions));
  },
);
