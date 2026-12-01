import { prisma } from "@/lib/prisma";
import { mergeQuestions, splitOpenQuestions } from "@/utils/open-questions";
import { readableVars } from "@/utils/readable-vars";

import { saveCaseQuestions } from "./case-questions.service";

/**
 * One-off cleanup of test case text written before the AI was told to use
 * plain words (scripts/clean-case-text.ts runs it):
 *
 * - "vars.LOGIN_ID" → "Login ID" (utils/readable-vars.ts);
 * - "(confirm with PO)" markers out of the text, their questions into the open
 *   questions (utils/open-questions.ts) — kept where a case's questions live,
 *   on the requirements it verifies or on the case.
 *
 * Saves the text the way every screen already shows it, so nothing people see
 * changes — only the edit form, which shows what is stored, gets clean. Safe
 * to run again: clean text is left alone. Cases keep their "last updated".
 */

type Text = {
  title: string;
  preconditions: string | null;
  steps: string | null;
  expectedResult: string | null;
};

/** The text cleaned, and the questions its markers held. */
export function cleanText(text: Text) {
  const split = splitOpenQuestions({
    preconditions: text.preconditions,
    steps: text.steps,
    expectedResult: text.expectedResult,
    openQuestions: null,
  });
  return {
    title: readableVars(text.title),
    preconditions: readableVars(split.preconditions) || null,
    steps: readableVars(split.steps) || null,
    expectedResult: readableVars(split.expectedResult) || null,
    questions: split.openQuestions ?? null,
  };
}

/**
 * A case the AI just wrote, saved the way people read it. The prompts ask for
 * plain words and separate open questions, but a reply can still slip in a
 * "vars.LOGIN_ID" or a "(confirm with PO)"; this makes sure neither is stored.
 */
export function cleanGenerated<
  T extends {
    title: string;
    preconditions?: string | null;
    steps?: string | null;
    expectedResult?: string | null;
    openQuestions?: string | null;
  },
>(draft: T): T {
  const clean = cleanText({
    title: draft.title,
    preconditions: draft.preconditions ?? null,
    steps: draft.steps ?? null,
    expectedResult: draft.expectedResult ?? null,
  });
  return {
    ...draft,
    title: clean.title,
    preconditions: clean.preconditions,
    steps: clean.steps,
    expectedResult: clean.expectedResult,
    openQuestions: mergeQuestions(draft.openQuestions, clean.questions),
  };
}

const changed = (before: Text, after: Text) =>
  (["title", "preconditions", "steps", "expectedResult"] as const).some((field) => before[field] !== after[field]);

export type CleanupExample = { kind: "case" | "draft"; label: string; field: string; before: string; after: string };

export async function cleanStoredCaseText({ apply }: { apply: boolean }) {
  const examples: CleanupExample[] = [];
  const example = (kind: CleanupExample["kind"], label: string, before: Text, after: Text) => {
    if (examples.length >= 5) return;
    const field = (["steps", "expectedResult", "preconditions", "title"] as const).find((f) => before[f] !== after[f])!;
    examples.push({ kind, label, field, before: before[field] ?? "", after: after[field] ?? "" });
  };

  // Test cases, the Trash included.
  const cases = await prisma.testCase.findMany({
    where: { deletedAt: undefined },
    select: {
      id: true,
      tcId: true,
      title: true,
      preconditions: true,
      steps: true,
      expectedResult: true,
      openQuestions: true,
      updatedAt: true,
      requirements: { select: { requirement: { select: { openQuestions: true } } } },
    },
  });
  let caseCount = 0;
  let questionCount = 0;
  for (const testCase of cases) {
    const clean = cleanText(testCase);
    if (!changed(testCase, clean)) continue;
    caseCount += 1;
    if (clean.questions) questionCount += 1;
    example("case", testCase.tcId, testCase, clean);
    if (!apply) continue;

    await prisma.$transaction(async (tx) => {
      // The whole list as shown today, plus what the markers held, saved where
      // this case's questions are kept.
      const openQuestions = clean.questions
        ? await saveCaseQuestions(
            tx,
            testCase.id,
            mergeQuestions(
              testCase.openQuestions,
              ...testCase.requirements.map(({ requirement }) => requirement.openQuestions),
              clean.questions,
            ),
          )
        : testCase.openQuestions;
      await tx.testCase.update({
        where: { id: testCase.id, deletedAt: undefined },
        data: {
          title: clean.title,
          preconditions: clean.preconditions,
          steps: clean.steps,
          expectedResult: clean.expectedResult,
          openQuestions,
          // A cleanup, not an edit: the list's "Last Updated" stays.
          updatedAt: testCase.updatedAt,
        },
      });
    });
  }

  // Drafts still waiting for review: accepted later, they bring clean text.
  const drafts = await prisma.testCaseDraft.findMany({
    where: { status: "PENDING" },
    select: { id: true, title: true, preconditions: true, steps: true, expectedResult: true, openQuestions: true },
  });
  let draftCount = 0;
  for (const draft of drafts) {
    const clean = cleanText(draft);
    if (!changed(draft, clean)) continue;
    draftCount += 1;
    example("draft", draft.title, draft, clean);
    if (!apply) continue;
    await prisma.testCaseDraft.update({
      where: { id: draft.id },
      data: {
        title: clean.title,
        preconditions: clean.preconditions,
        steps: clean.steps,
        expectedResult: clean.expectedResult,
        openQuestions: mergeQuestions(draft.openQuestions, clean.questions),
      },
    });
  }

  return { cases: caseCount, casesWithQuestions: questionCount, drafts: draftCount, examples };
}
