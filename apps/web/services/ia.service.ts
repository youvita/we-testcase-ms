import { Prisma, type IaVersionOrigin } from "@prisma/client";

import { badRequest, conflict, notFound } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import type {
  IaAddItemInput,
  IaChangeDto,
  IaMoveItemInput,
  IaDto,
  IaItemDto,
  IaSourceDto,
  IaUndoEffectDto,
  IaUpdateItemInput,
  IaVersionDto,
  IaVersionSummaryDto,
} from "@wetestcase/dto";
import { IA_LEVELS } from "@wetestcase/dto";
import {
  applyIaDecisions,
  changeCounts,
  countChanges,
  compareCodes,
  depthOf,
  diffIa,
  iaCounts,
  iaRequirements,
  isWithin,
  moveIaItem as moveWithinParent,
  nextChildCode,
  renamedCode,
  normalizeIa,
  spellOutIa,
  renderIaText,
  type RawIaItem,
} from "@/utils/ia-tree";

import {
  addRequirementDocVersion,
  startRequirementReading,
  undoLatestDocVersion,
  type ReadingTally,
} from "./requirement.service";
import { telegramRequirementsToVerify } from "./telegram.service";

/**
 * The project's IA: Module > Feature > Sub-feature > Sub-feature L2, each
 * item with its navigation path, steps and next screen (utils/ia-tree.ts).
 *
 * It is kept as whole versions (IaVersion). The latest APPLIED one is the IA
 * as it stands; a PROPOSED one is a change waiting for QA — drafted by the AI
 * from the PRD and FRD, imported from the IA template, or edited by hand.
 * There is at most one proposal at a time, and nothing it says counts until
 * QA applies it, accepting or rejecting each change.
 *
 * Applying writes the IA as a new version of the project's IA document
 * (RequirementDoc.iaManaged) and reads it into requirements, one per item
 * below module level and coded by Item ID — so coverage, test case drafting,
 * the "requirement changed" flag on linked cases and the storyboard all work
 * as they do for an uploaded document.
 */

const versionSelect = {
  id: true,
  version: true,
  status: true,
  origin: true,
  items: true,
  changes: true,
  sources: true,
  summary: true,
  createdAt: true,
  appliedAt: true,
  createdBy: { select: { id: true, name: true } },
  appliedBy: { select: { id: true, name: true } },
} satisfies Prisma.IaVersionSelect;

type VersionRow = Prisma.IaVersionGetPayload<{ select: typeof versionSelect }>;

const itemsOf = (row: { items: Prisma.JsonValue } | null): IaItemDto[] =>
  ((row?.items ?? []) as unknown as IaItemDto[]).slice().sort((a, b) => compareCodes(a.code, b.code));

function toDto(row: VersionRow, changes?: IaChangeDto[]): IaVersionDto {
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    origin: row.origin,
    summary: row.summary,
    sources: (row.sources ?? []) as unknown as IaSourceDto[],
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    appliedAt: row.appliedAt?.toISOString() ?? null,
    appliedBy: row.appliedBy,
    items: itemsOf(row),
    changes: changes ?? ((row.changes ?? []) as unknown as IaChangeDto[]),
  };
}

function currentRow(projectId: string) {
  return prisma.iaVersion.findFirst({
    where: { projectId, status: "APPLIED" },
    orderBy: { version: "desc" },
    select: versionSelect,
  });
}

function proposalRow(projectId: string) {
  return prisma.iaVersion.findFirst({
    where: { projectId, status: "PROPOSED" },
    orderBy: { createdAt: "desc" },
    select: versionSelect,
  });
}

function iaDoc(projectId: string) {
  return prisma.requirementDoc.findFirst({
    where: { projectId, iaManaged: true },
    select: { id: true, content: true },
  });
}

/** The IA as it stands, as items; empty before the first version is applied. */
export async function currentIaItems(projectId: string): Promise<IaItemDto[]> {
  return itemsOf(await currentRow(projectId));
}

/**
 * Codes a new item must not take: every code the IA document's requirements
 * have had, dropped ones included. Reusing one would hand the new item an
 * old requirement and its test cases.
 */
export async function reservedIaCodes(projectId: string): Promise<string[]> {
  const rows = await prisma.requirement.findMany({
    where: { projectId, doc: { iaManaged: true } },
    select: { code: true },
  });
  return rows.map((row) => row.code);
}

export async function getIa(projectId: string): Promise<IaDto> {
  const [current, proposal, doc, applied] = await Promise.all([
    currentRow(projectId),
    proposalRow(projectId),
    iaDoc(projectId),
    appliedSources(projectId),
  ]);
  const outdatedSources = await staleSources(projectId, applied);
  const currentItems = itemsOf(current);

  const requirements = doc
    ? await prisma.requirement.findMany({
        // Removed ones too: their test cases are shown on the removed item, to retire.
        where: { docId: doc.id, status: { in: ["ACTIVE", "REMOVED"] } },
        orderBy: { status: "asc" },
        select: {
          id: true,
          code: true,
          status: true,
          testCases: {
            // Nested, so the Trash is left out by hand.
            where: { testCase: { deletedAt: null } },
            orderBy: { testCase: { tcId: "asc" } },
            select: {
              requirementChangedAt: true,
              testCase: {
                select: {
                  id: true,
                  tcId: true,
                  title: true,
                  status: true,
                  platform: true,
                  script: { select: { testCaseId: true } },
                },
              },
            },
          },
        },
      })
    : [];

  const proposalChanges = proposal ? diffIa(currentItems, itemsOf(proposal)) : [];
  // Changed or dropped by the proposal: their cases get "requirement changed".
  const touched = new Set(proposalChanges.filter((change) => change.kind !== "ADDED").map((change) => change.code));
  const affected = new Set(
    requirements
      .filter((req) => req.status === "ACTIVE" && touched.has(req.code))
      .flatMap((req) => req.testCases.map(({ testCase }) => testCase.id)),
  );

  return {
    current: current ? toDto(current) : null,
    proposal: proposal ? toDto(proposal, proposalChanges) : null,
    docId: doc?.id ?? null,
    coverage: inForceFirst(requirements).map((req) => ({
      code: req.code,
      requirementId: req.id,
      removed: req.status === "REMOVED",
      testCases: req.testCases.map(({ requirementChangedAt, testCase: { script, ...testCase } }) => ({
        ...testCase,
        hasScript: Boolean(script),
        flagged: requirementChangedAt !== null,
      })),
    })),
    affectedCases: affected.size,
    outdatedSources,
    goBackTo: goBackPlan(applied, undoneIn(outdatedSources)).goBackTo,
  };
}

type AppliedSources = { version: number | null; sources: IaSourceDto[] | null };

/** Applied versions, newest first, with what each was generated from; null for one edited by hand or imported. */
async function appliedSources(projectId: string): Promise<AppliedSources[]> {
  const rows = await prisma.iaVersion.findMany({
    where: { projectId, status: "APPLIED" },
    orderBy: { version: "desc" },
    select: { version: true, sources: true },
  });
  return rows.map((row) => ({ version: row.version, sources: row.sources as unknown as IaSourceDto[] | null }));
}

/** What an IA was last generated from: its own sources, or those of the version it was edited from. */
const basisOf = (applied: AppliedSources[]) => applied.find((row) => row.sources !== null);

/**
 * The documents the IA was last generated from whose version is another one
 * now: a newer one, which regenerating takes in, or an earlier one because
 * the version it was generated from was undone.
 */
async function staleSources(projectId: string, applied: AppliedSources[]): Promise<IaDto["outdatedSources"]> {
  const latest = basisOf(applied)?.sources ?? [];
  if (!latest.length) return [];
  const docs = await prisma.requirementDoc.findMany({
    where: { id: { in: latest.map((source) => source.docId) }, projectId },
    select: { id: true, title: true, version: true },
  });
  return latest.flatMap((source) => {
    const doc = docs.find((row) => row.id === source.docId);
    if (!doc) return [];
    // Undone before that was marked on the source: the document is behind it.
    const undone = Boolean(source.undone) || doc.version < source.version;
    return undone || doc.version > source.version
      ? [{ docId: doc.id, title: doc.title, usedVersion: source.version, currentVersion: doc.version, undone }]
      : [];
  });
}

/**
 * The IA version from before a document version that is `gone`. Only when
 * nothing else would be lost with it: no edits since, and no other document
 * that went in at the same time.
 */
function goBackPlan(
  applied: AppliedSources[],
  gone: (source: IaSourceDto) => boolean,
): Pick<IaUndoEffectDto, "usesIt" | "goBackTo" | "reason"> {
  const basis = basisOf(applied);
  if (!basis?.sources?.some(gone)) return { usesIt: false, goBackTo: null, reason: null };
  const stays = (reason: IaUndoEffectDto["reason"]) => ({ usesIt: true, goBackTo: null, reason });
  if (basis !== applied[0]) return stays("EDITED");

  const index = applied.findIndex((row) => !row.sources?.some(gone));
  if (index === -1) return stays("FIRST");
  const before = applied.slice(index);
  // Edited by hand from a version that had it too.
  if (basisOf(before)?.sources?.some(gone)) return stays("EDITED");

  const had = new Set(before.flatMap((row) => (row.sources ?? []).map((one) => `${one.docId}:${one.version}`)));
  const others = applied.slice(0, index).flatMap((row) => (row.sources ?? []).filter((source) => !gone(source)));
  if (others.some((source) => !had.has(`${source.docId}:${source.version}`))) return stays("OTHER_DOCS");
  return { usesIt: true, goBackTo: before[0]!.version, reason: null };
}

/** Sources whose version was undone, as staleSources finds them. */
const undoneIn = (stale: IaDto["outdatedSources"]) => (source: IaSourceDto) =>
  stale.some((one) => one.undone && one.docId === source.docId && one.usedVersion === source.version);

/** What undoing this document's latest version would mean for the IA. */
export async function iaUndoEffect(docId: string): Promise<IaUndoEffectDto> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, version: true },
  });
  if (!doc) throw notFound("Document");
  const gone = (source: IaSourceDto) => !source.undone && source.docId === docId && source.version === doc.version;
  const [applied, proposal] = await Promise.all([appliedSources(doc.projectId), proposalRow(doc.projectId)]);
  const drafted = ((proposal?.sources ?? []) as unknown as IaSourceDto[]).some(gone);
  return { ...goBackPlan(applied, gone), waiting: proposal ? (drafted ? "SAME" : "OTHER") : null };
}

/**
 * Undo a document's latest version, and propose the IA from before it when
 * the IA was generated from it. QA applies that like any proposal, and the
 * IA's requirements follow. When it cannot be proposed the IA page says the
 * version was undone.
 */
export async function undoDocVersion(
  docId: string,
  userId: string,
): Promise<{ version: number; iaGoesBackTo: number | null }> {
  const effect = await iaUndoEffect(docId);
  const { projectId } = await prisma.requirementDoc.findUniqueOrThrow({
    where: { id: docId },
    select: { projectId: true },
  });
  const { version } = await undoLatestDocVersion(docId);
  if (effect.goBackTo === null || effect.waiting) return { version, iaGoesBackTo: null };
  try {
    await proposeIaGoBack(projectId, userId);
    return { version, iaGoesBackTo: effect.goBackTo };
  } catch (error) {
    // The document is undone either way, and the IA page still offers this.
    console.error("[ia] proposing the earlier IA failed", error);
    return { version, iaGoesBackTo: null };
  }
}

/**
 * Propose the IA as it was before the undone document version. Its items keep
 * their Item IDs, so one that comes back gets its requirement and test cases.
 */
export async function proposeIaGoBack(projectId: string, userId: string): Promise<IaVersionDto> {
  if (await proposalRow(projectId)) throw conflict(PROPOSAL_WAITING);
  const applied = await appliedSources(projectId);
  const { goBackTo } = goBackPlan(applied, undoneIn(await staleSources(projectId, applied)));
  if (goBackTo === null) throw badRequest("There is no earlier IA to go back to.");
  const [current, earlier] = await Promise.all([currentIaItems(projectId), getIaVersion(projectId, goBackTo)]);
  const basis = basisOf(applied.filter((row) => row.version! <= goBackTo));
  const row = await prisma.iaVersion.create({
    data: {
      projectId,
      createdById: userId,
      origin: "MANUAL",
      items: earlier.items as unknown as Prisma.InputJsonArray,
      // Empty rather than null: null would count as an edit of the version it leaves behind.
      sources: (basis?.sources ?? []) as unknown as Prisma.InputJsonArray,
      summary: `Back to IA version ${goBackTo}`,
    },
    select: versionSelect,
  });
  return toDto(row, diffIa(current, earlier.items));
}

/** One requirement per code: the one in force when there is one (ACTIVE sorts before REMOVED). */
function inForceFirst<T extends { code: string }>(requirements: T[]): T[] {
  const seen = new Set<string>();
  return requirements.filter((req) => !seen.has(req.code) && Boolean(seen.add(req.code)));
}

/** Applied versions, newest first. */
export async function listIaVersions(projectId: string): Promise<IaVersionSummaryDto[]> {
  const rows = await prisma.iaVersion.findMany({
    where: { projectId, status: "APPLIED" },
    orderBy: { version: "desc" },
    select: versionSelect,
  });
  return rows.map((row) => {
    const { items, changes, ...dto } = toDto(row);
    return { ...dto, itemCount: items.length, ...countChanges(changes, items) };
  });
}

export async function getIaVersion(projectId: string, version: number): Promise<IaVersionDto> {
  const row = await prisma.iaVersion.findUnique({
    where: { projectId_version: { projectId, version } },
    select: versionSelect,
  });
  if (!row) throw notFound("IA version");
  return toDto(row);
}

// ---------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------

const PROPOSAL_WAITING =
  "There is already a proposed IA waiting for review. Apply or discard it first.";

/**
 * A new proposal from a whole IA: numbered so that items the IA already has
 * keep their Item IDs and new ones take fresh ones.
 */
export async function createIaProposal(
  projectId: string,
  userId: string,
  input: {
    origin: IaVersionOrigin;
    items: RawIaItem[];
    sources?: IaSourceDto[];
    summary?: string;
    jobId?: string;
  },
): Promise<IaVersionDto> {
  if (await proposalRow(projectId)) throw conflict(PROPOSAL_WAITING);
  const current = await currentIaItems(projectId);
  const items = normalizeIa(input.items, {
    keep: current.map((item) => item.code),
    reserved: await reservedIaCodes(projectId),
  });
  if (!items.length) throw badRequest("The IA has no items.");

  const row = await prisma.iaVersion.create({
    data: {
      projectId,
      createdById: userId,
      origin: input.origin,
      items: items as unknown as Prisma.InputJsonArray,
      sources: input.sources ? (input.sources as unknown as Prisma.InputJsonArray) : Prisma.DbNull,
      summary: input.summary ?? null,
      jobId: input.jobId ?? null,
    },
    select: versionSelect,
  });
  return toDto(row, diffIa(current, items));
}

/** The proposal to edit by hand: the one waiting, or a copy of the IA as it stands. */
export async function startIaEdit(projectId: string, userId: string): Promise<IaVersionDto> {
  const waiting = await proposalRow(projectId);
  if (waiting) return toDto(waiting, diffIa(await currentIaItems(projectId), itemsOf(waiting)));
  const row = await prisma.iaVersion.create({
    data: {
      projectId,
      createdById: userId,
      origin: "MANUAL",
      items: (await currentIaItems(projectId)) as unknown as Prisma.InputJsonArray,
      sources: Prisma.DbNull,
    },
    select: versionSelect,
  });
  return toDto(row, []);
}

/** Change the waiting proposal's items, and save them. */
async function editProposal(projectId: string, change: (items: IaItemDto[], current: IaItemDto[]) => Promise<IaItemDto[]> | IaItemDto[]) {
  const proposal = await proposalRow(projectId);
  if (!proposal) throw badRequest("There is no proposed IA to edit. Start editing first.");
  const current = await currentIaItems(projectId);
  const items = spellOutIa((await change(itemsOf(proposal), current)).sort((a, b) => compareCodes(a.code, b.code)));
  const { count } = await prisma.iaVersion.updateMany({
    where: { id: proposal.id, status: "PROPOSED" },
    data: { items: items as unknown as Prisma.InputJsonArray },
  });
  if (count === 0) throw conflict("The proposal was applied or discarded meanwhile.");
  return toDto({ ...proposal, items: items as unknown as Prisma.JsonValue }, diffIa(current, items));
}

/** A new item: the last child of its parent, or a new module at the end. */
export function addIaItem(projectId: string, input: IaAddItemInput): Promise<IaVersionDto> {
  return editProposal(projectId, async (items, current) => {
    const parent = input.parentCode ? items.find((item) => item.code === input.parentCode) : null;
    if (input.parentCode && !parent) throw badRequest(`There is no item ${input.parentCode} to add under.`);
    const depth = parent ? depthOf(parent.level) + 1 : 0;
    const level = IA_LEVELS[depth];
    if (!level) throw badRequest("A Sub-feature L2 is the deepest level: it cannot have items under it.");

    const used = [...items, ...current].map((item) => item.code).concat(await reservedIaCodes(projectId));
    const { parentCode: _parent, ...text } = input;
    const [item] = normalizeIa([{ ...text, level, name: input.name }]);
    return [...items, { ...item!, code: nextChildCode(parent?.code ?? null, used), parentCode: parent?.code ?? null, level }];
  });
}

export function updateIaItem(projectId: string, code: string, input: IaUpdateItemInput): Promise<IaVersionDto> {
  return editProposal(projectId, (items) => {
    const at = items.findIndex((item) => item.code === code);
    if (at < 0) throw notFound(`Item ${code}`);
    const next = { ...items[at]! };
    for (const [field, value] of Object.entries(input)) {
      if (value !== undefined) (next as Record<string, string>)[field] = value.trim();
    }
    if (!next.name) throw badRequest("Name the item");
    return items.map((item, i) => (i === at ? next : item));
  });
}

/**
 * Move an item up or down among its siblings, in the proposal. Order is Item
 * ID order, so the siblings trade Item IDs. An Item ID the applied IA uses, or
 * ever used, belongs to a requirement and its test cases: an item holding one
 * keeps it, so only items new in this proposal move.
 */
export function moveIaItem(projectId: string, code: string, input: IaMoveItemInput): Promise<IaVersionDto> {
  return editProposal(projectId, async (items, current) => {
    if (!items.some((item) => item.code === code)) throw notFound(`Item ${code}`);
    const moved = moveWithinParent(items, code, input.position);
    if (moved.renames.size === 0) return items;
    const fixed = new Set([...current.map((item) => item.code), ...(await reservedIaCodes(projectId))]);
    const touched = items.filter((item) => [...moved.renames.keys()].some((from) => isWithin(item.code, from)));
    const clash = touched.find((item) => fixed.has(item.code) || fixed.has(renamedCode(item.code, moved.renames)));
    if (clash) {
      throw badRequest(
        "Only items new in this proposal can be reordered: an item of the applied IA keeps its Item ID, so its requirement and test cases stay with it.",
      );
    }
    return moved.items;
  });
}

/** Take an item out of the proposal, with everything under it. */
export function removeIaItem(projectId: string, code: string): Promise<IaVersionDto> {
  return editProposal(projectId, (items) => {
    if (!items.some((item) => item.code === code)) throw notFound(`Item ${code}`);
    return items.filter((item) => !isWithin(item.code, code));
  });
}

export async function discardIaProposal(projectId: string, versionId: string): Promise<void> {
  const { count } = await prisma.iaVersion.updateMany({
    where: { id: versionId, projectId, status: "PROPOSED" },
    data: { status: "DISCARDED" },
  });
  if (count === 0) throw notFound("Proposed IA");
}

// ---------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------

export type IaApplyResult = {
  version: IaVersionDto;
  docId: string;
  requirements: ReadingTally;
};

/**
 * Apply the proposal, less the changes QA rejected (by Item ID): it becomes
 * the next version of the IA, of its document, and of its requirements.
 *
 * The document and its requirements are written first and the version marked
 * applied last, so a failure part-way leaves the proposal to apply again; a
 * second reading of the same document version keeps what the first found.
 */
export async function applyIaProposal(
  projectId: string,
  versionId: string,
  userId: string,
  input: { reject?: string[] } = {},
): Promise<IaApplyResult> {
  const proposal = await prisma.iaVersion.findFirst({
    where: { id: versionId, projectId, status: "PROPOSED" },
    select: versionSelect,
  });
  if (!proposal) throw notFound("Proposed IA");
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true, version: true },
  });
  if (!project) throw notFound("Project");

  const before = await currentIaItems(projectId);
  const items = applyIaDecisions(before, itemsOf(proposal), input.reject ?? []);
  const changes = diffIa(before, items);
  if (!items.length) throw badRequest("The IA would have no items left.");
  if (!changes.length) {
    throw badRequest("Nothing to apply: with these choices the IA stays as it is. Discard the proposal instead.");
  }

  const content = renderIaText(items, { project: project.name, version: project.version });
  let doc = await iaDoc(projectId);
  if (!doc) {
    doc = await prisma.requirementDoc.create({
      data: {
        projectId,
        createdById: userId,
        title: `${project.name} — IA`,
        kind: "FRD",
        iaManaged: true,
        fileName: null,
        content,
        charCount: content.length,
      },
      select: { id: true, content: true },
    });
  } else if (doc.content !== content) {
    await addRequirementDocVersion(doc.id, userId, { fileName: null, content });
  }

  const reading = await startRequirementReading(doc.id);
  const requirements = iaRequirements(items);
  reading.expect(requirements.map((requirement) => requirement.code));
  for (const [position, requirement] of requirements.entries()) {
    await reading.save(requirement, position);
  }
  const tally = await reading.finish();
  await retireDroppedRequirements(doc.id);

  const applied = await prisma.$transaction(async (tx) => {
    const last = await tx.iaVersion.aggregate({ where: { projectId }, _max: { version: true } });
    const { count } = await tx.iaVersion.updateMany({
      where: { id: proposal.id, status: "PROPOSED" },
      data: {
        status: "APPLIED",
        version: (last._max.version ?? 0) + 1,
        items: items as unknown as Prisma.InputJsonArray,
        changes: changes as unknown as Prisma.InputJsonArray,
        appliedAt: new Date(),
        appliedById: userId,
        summary: proposal.summary ?? `${iaCounts(items)} — ${changeCounts(changes, items)}`,
      },
    });
    if (count === 0) throw conflict("The proposal was applied or discarded meanwhile.");
    return tx.iaVersion.findUniqueOrThrow({ where: { id: proposal.id }, select: versionSelect });
  });

  telegramRequirementsToVerify(doc.id);
  return { version: toDto(applied), docId: doc.id, requirements: tally };
}

/**
 * The requirements of items the IA no longer has, or now marks Removed. On
 * an uploaded document such a requirement is only "not found" until QA says
 * it was removed; here QA already said so by applying the proposal. So it is
 * removed now, and its test cases are flagged: to move to the Trash, or to
 * keep if they still test something.
 */
async function retireDroppedRequirements(docId: string) {
  const dropped = await prisma.requirement.findMany({
    where: { docId, status: "ACTIVE", change: "MISSING" },
    select: { id: true },
  });
  if (!dropped.length) return;
  const ids = dropped.map((row) => row.id);
  await prisma.$transaction([
    prisma.requirement.updateMany({ where: { id: { in: ids } }, data: { status: "REMOVED", possibleMatchId: null } }),
    prisma.testCaseRequirement.updateMany({
      where: { requirementId: { in: ids } },
      data: { requirementChangedAt: new Date() },
    }),
  ]);
}
