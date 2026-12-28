import { prisma } from "@/lib/prisma";
import type { ImpactText } from "@wetestcase/dto";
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
  items?: ImpactItem[];
};
type ImpactItem = {
  id: string;
  decision: SuggestionState["decision"];
  draftId?: string | null;
  before: ImpactText | null;
  after: ImpactText | null;
};

export type LatestCoverage = Omit<StoredCoverage, "points"> & {
  jobId: string;
  finishedAt: Date;
  points: SettledPoint[];
  /** Cases made from this check's own suggestions. */
  madeFromIt: string[];
  /** The suggestions its matches depend on, by id. */
  items: Map<string, ImpactItem>;
};

export async function latestCoverage(where: {
  projectId: string;
  docId?: string;
  /** This check, also while it is finishing, instead of the latest. */
  jobId?: string;
}): Promise<Map<string, LatestCoverage>> {
  const jobs = await prisma.aiJob.findMany({
    where: {
      projectId: where.projectId,
      docId: where.docId ?? { not: null },
      ...(where.jobId ? { id: where.jobId } : { status: "SUCCEEDED" }),
      OR: [
        { kind: "CHECK_COVERAGE" },
        // Impact checks from before they covered this have none.
        { kind: "CHECK_IMPACT", result: { path: ["coverage", "docVersion"], gte: 1 } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["docId"],
    select: { id: true, docId: true, kind: true, result: true, finishedAt: true, createdAt: true },
  });
  const loaded = jobs.flatMap((job) => {
    if (!job.result) return [];
    const impact = job.kind === "CHECK_IMPACT" ? (job.result as unknown as ImpactPart) : null;
    const stored = impact ? { ...impact.coverage!, impactJobId: job.id } : (job.result as unknown as StoredCoverage);
    return [{ jobId: job.id, docId: job.docId!, finishedAt: job.finishedAt ?? job.createdAt, stored, items: impact?.items }];
  });
  const impactIds = loaded.flatMap(({ stored, items }) => (!items && stored.impactJobId ? [stored.impactJobId] : []));
  const itemsOf = new Map(
    impactIds.length
      ? (await prisma.aiJob.findMany({ where: { id: { in: impactIds } }, select: { id: true, result: true } })).map(
          (job) => [job.id, (job.result as unknown as ImpactPart | null)?.items ?? []],
        )
      : [],
  );
  const checks = loaded.map((check) => ({
    ...check,
    items: check.items ?? itemsOf.get(check.stored.impactJobId ?? "") ?? [],
  }));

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
      ...stored.points.flatMap((point) => [
        ...point.matches.flatMap((match) => match.testCaseId || []),
        ...(point.decision?.action === "LINKED" ? [point.decision.testCaseId] : []),
      ]),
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
    checks.map(({ jobId, docId, finishedAt, stored, items }) => {
      const states = new Map<string, SuggestionState>(
        items.map((item) => [item.id, { decision: item.decision, draft: drafts.get(item.draftId ?? "") ?? null }]),
      );
      return [
        docId,
        {
          ...stored,
          jobId,
          finishedAt,
          points: settlePoints(stored.points, states, exists),
          madeFromIt: madeFrom(items),
          items: new Map(items.map((item) => [item.id, item])),
        },
      ];
    }),
  );
}
