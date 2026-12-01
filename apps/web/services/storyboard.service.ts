import { badRequest, notFound } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import type { StoryboardDto } from "@wetestcase/dto";
import { buildStoryboard, isStoryboardText } from "@/utils/storyboard";

/**
 * The storyboard of a document filled in from the IA template (see
 * utils/storyboard.ts), each item with the test cases of the requirement read
 * from its row — matched by Item ID, the requirement's code.
 */
export async function getStoryboard(docId: string): Promise<StoryboardDto> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { id: true, title: true, version: true, content: true },
  });
  if (!doc) throw notFound("Document not found");
  if (!isStoryboardText(doc.content)) {
    throw badRequest("This document is not filled in from the IA template: it has no Navigation Path and Next Screen.");
  }

  const board = buildStoryboard(doc.content);
  const requirements = await prisma.requirement.findMany({
    where: { docId, status: "ACTIVE", code: { in: board.items.map((item) => item.id) } },
    select: {
      id: true,
      code: true,
      testCases: {
        // Nested, so the Trash is left out by hand.
        where: { testCase: { deletedAt: null } },
        select: { testCase: { select: { id: true, tcId: true, title: true, status: true } } },
        orderBy: { testCase: { tcId: "asc" } },
      },
    },
  });
  const byCode = new Map(requirements.map((requirement) => [requirement.code, requirement]));

  return {
    docId: doc.id,
    title: doc.title,
    version: doc.version,
    screens: board.screens,
    edges: board.edges,
    unplaced: board.unplaced,
    items: board.items.map((item) => {
      const requirement = byCode.get(item.id);
      return {
        ...item,
        requirementId: requirement?.id ?? null,
        testCases: requirement?.testCases.map(({ testCase }) => testCase) ?? [],
      };
    }),
  };
}
