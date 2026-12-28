import { prisma } from "@/lib/prisma";
import { settlePoints, type SettledPoint, type StoredCoverage, type SuggestionState } from "@/utils/doc-coverage";

/**
 * Where each document's coverage stands, read from its latest finished check:
 * a CHECK_IMPACT job, which works it out while it reads the cases, or a later
 * CHECK_COVERAGE one. Accepting a suggestion changes the coverage without
 * another check, because each match says which suggestion it depends on.
 */

/** The parts of a CHECK_IMPACT result the coverage depends on (ai-impact.service.ts). */
type ImpactPart = {
  coverage?: StoredCoverage;
  items?: { id: string; decision: SuggestionState["decision"]; draftId?: string | null }[];
};

export type LatestCoverage = Omit<StoredCoverage, "points"> & {
  finishedAt: Date;
  points: SettledPoint[];
  /** Cases made from this check's own suggestions. */
  madeFromIt: string[];
};

export async function latestCoverage(where: { projectId: string; docId?: string }): Promise<Map<string, LatestCoverage>> {
  const jobs = await prisma.aiJob.findMany({
    where: {
      projectId: where.projectId,
      docId: where.docId ?? { not: null },
      status: "SUCCEEDED",
      OR: [
        { kind: "CHECK_COVERAGE" },
        // Impact checks from before they covered this have none.
        { kind: "CHECK_IMPACT", result: { path: ["coverage", "docVersion"], gte: 1 } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["docId"],
    select: { docId: true, kind: true, result: true, finishedAt: true, createdAt: true },
  });
  const checks = jobs.flatMap((job) => {
    if (!job.result) return [];
    const impact = job.kind === "CHECK_IMPACT" ? (job.result as unknown as ImpactPart) : null;
    const stored = impact ? impact.coverage! : (job.result as unknown as StoredCoverage);
    return [{ docId: job.docId!, finishedAt: job.finishedAt ?? job.createdAt, stored, items: impact?.items ?? [] }];
  });

  const draftIds = checks.flatMap(({ items }) => items.flatMap((item) => (item.draftId ? [item.draftId] : [])));
  const drafts = new Map(
    draftIds.length
      ? (
          await prisma.testCaseDraft.findMany({
            where: { projectId: where.projectId, id: { in: draftIds } },
            select: { id: true, status: true, testCaseId: true },
          })
        ).map((draft) => [draft.id, draft])
      : [],
  );
  const madeFrom = (items: NonNullable<ImpactPart["items"]>) =>
    items.flatMap((item) => drafts.get(item.draftId ?? "")?.testCaseId ?? []);

  const ids = new Set(
    checks.flatMap(({ stored, items }) => [
      ...stored.points.flatMap((point) => point.matches.flatMap((match) => match.testCaseId || [])),
      ...madeFrom(items),
    ]),
  );
  const exists = new Set(
    ids.size
      ? (
          await prisma.testCase.findMany({
            where: { projectId: where.projectId, id: { in: [...ids] } },
            select: { id: true },
          })
        ).map((row) => row.id)
      : [],
  );

  return new Map(
    checks.map(({ docId, finishedAt, stored, items }) => {
      const states = new Map<string, SuggestionState>(
        items.map((item) => [item.id, { decision: item.decision, draft: drafts.get(item.draftId ?? "") ?? null }]),
      );
      return [
        docId,
        { ...stored, finishedAt, points: settlePoints(stored.points, states, exists), madeFromIt: madeFrom(items) },
      ];
    }),
  );
}
