import {
  Prisma,
  type RequirementChange,
  type RequirementDocKind,
  type RequirementStatus,
} from "@prisma/client";

import { prisma, type Tx } from "@/lib/prisma";
import { badRequest, conflict, notFound } from "@/lib/api";
import type {
  IaSourceDto,
  RequirementDocDto,
  RequirementDocVersionDto,
  RequirementDto,
  RequirementInput,
  RequirementReviewInput,
  RequirementSnapshot,
} from "@wetestcase/dto";
import { DEV_REQUEST_HEAD_CHARS, englishDevRequest, readDevRequest } from "@/utils/dev-request";
import { countCovered, pointCoverage } from "@/utils/doc-coverage";
import { API_SPEC_MARKER } from "@/utils/openapi-markdown";
import { findMatch, sameRequirementText } from "@/utils/requirement-match";

import { latestCoverage } from "./doc-coverage.service";
import { assertProjectExists } from "./project.service";

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/**
 * Refuse a change made from the Documents tab to the IA document: it is
 * written from the project's IA (ia.service.ts), so an upload, a reading by
 * the AI, an undo or a delete there would be overwritten — or would cut the
 * IA's requirements loose. It is changed on the IA page.
 */
export async function assertUploadedDoc(docId: string) {
  const doc = await prisma.requirementDoc.findUnique({ where: { id: docId }, select: { iaManaged: true } });
  if (!doc) throw notFound("Document");
  if (doc.iaManaged) {
    throw badRequest("This document is written from the project's IA. Change it on the IA page (Requirements › IA).");
  }
}

/**
 * The documents the project's IA was generated from — by any applied version
 * or the proposal waiting for review. Their requirements come from the IA's
 * items, so they are not read into requirements of their own: that would
 * list every feature twice.
 */
export async function iaSourceDocIds(
  projectId: string,
  options: { appliedOnly?: boolean } = {},
): Promise<Set<string>> {
  const versions = await prisma.iaVersion.findMany({
    where: { projectId, status: { in: options.appliedOnly ? ["APPLIED"] : ["APPLIED", "PROPOSED"] } },
    select: { sources: true },
  });
  const ids = new Set<string>();
  for (const { sources } of versions) {
    for (const source of (sources ?? []) as { docId?: string }[]) if (source.docId) ids.add(source.docId);
  }
  return ids;
}

/**
 * Each document's versions that an applied IA version was generated from. A
 * release's file of only its changes, uploaded as a new version, leaves the
 * earlier version still describing the rest — so all of them count.
 */
export async function iaSourceVersions(projectId: string): Promise<Map<string, Set<number>>> {
  const versions = await prisma.iaVersion.findMany({
    where: { projectId, status: "APPLIED" },
    select: { sources: true },
  });
  const used = new Map<string, Set<number>>();
  for (const { sources } of versions) {
    for (const source of (sources ?? []) as { docId?: string; version?: number; undone?: boolean }[]) {
      // An undone version's number goes to the next upload, which the IA has not seen.
      if (!source.docId || typeof source.version !== "number" || source.undone) continue;
      if (!used.has(source.docId)) used.set(source.docId, new Set());
      used.get(source.docId)!.add(source.version);
    }
  }
  return used;
}

/** Refuse to read an IA source into requirements of its own (iaSourceDocIds). */
export async function assertNotIaSource(projectId: string, docId: string) {
  if ((await iaSourceDocIds(projectId)).has(docId)) {
    throw badRequest(
      "This document was used to generate the IA, so its requirements are the IA's items. Reading it too would list them twice. To take in its changes, regenerate the IA under Requirements › Documents.",
    );
  }
}

/**
 * Remove the requirements an IA source was read into before the IA used it:
 * the IA's items cover them now. Their test cases keep the link, unflagged —
 * they were not wrong, only counted against the duplicate.
 */
export async function removeIaSourceRequirements(docId: string): Promise<{ removed: number }> {
  const doc = await prisma.requirementDoc.findUnique({ where: { id: docId }, select: { projectId: true } });
  if (!doc) throw notFound("Document");
  if (!(await iaSourceDocIds(doc.projectId)).has(docId)) {
    throw badRequest("This document was not used to generate the IA: its requirements are its own.");
  }
  const { count } = await prisma.requirement.updateMany({
    where: { docId, status: "ACTIVE" },
    data: { status: "REMOVED", possibleMatchId: null },
  });
  return { removed: count };
}

/** The project's development requests (utils/dev-request.ts), by document, without loading their text. */
async function devRequestDocs(projectId: string): Promise<Map<string, { id: string; docTitle: string }>> {
  const rows = await prisma.$queryRaw<{ id: string; title: string; head: string }[]>`
    SELECT "id", "title", left("content", ${DEV_REQUEST_HEAD_CHARS}::int) AS "head"
    FROM "RequirementDoc"
    WHERE "projectId" = ${projectId} AND ("content" LIKE '---%' OR "content" LIKE '#%')
    ORDER BY "createdAt"
  `;
  return new Map(
    rows.flatMap((row) => {
      const request = readDevRequest(row.head);
      return request ? [[row.id, { id: request.id, docTitle: row.title }] as const] : [];
    }),
  );
}

export async function createRequirementDoc(
  projectId: string,
  userId: string,
  input: {
    title: string;
    kind: RequirementDocKind;
    fileName: string | null;
    content: string;
    folder?: string | null;
  },
) {
  await assertProjectExists(projectId);
  const content = englishDevRequest(input.content);
  // The same file again adds nothing, and regenerating the IA from it would only reword it.
  const same = await prisma.requirementDoc.findFirst({
    where: { projectId, iaManaged: false, charCount: content.length, content },
    select: { title: true, version: true },
  });
  if (same) {
    throw badRequest(
      `This is the same text as "${same.title}" (v${same.version}), already added. To update a document, use Upload new version on it.`,
    );
  }
  // Sent again, or uploaded from its bundle too: one document per request.
  const request = readDevRequest(content);
  if (request) {
    const [sameId] = [...(await devRequestDocs(projectId))].filter(([, one]) => one.id === request.id);
    if (sameId) {
      throw badRequest(
        `${request.id} is already added as "${sameId[1].docTitle}". If it was corrected and sent again, use Upload new version on it.`,
      );
    }
  }
  return prisma.requirementDoc.create({
    data: {
      projectId,
      createdById: userId,
      title: input.title.trim(),
      kind: input.kind,
      folder: input.folder?.trim() || null,
      fileName: input.fileName,
      content,
      charCount: content.length,
    },
    select: { id: true },
  });
}

/** Suggestions still to review of each document's latest finished impact check (ai-impact.service.ts). */
async function openImpactByDoc(projectId: string): Promise<Map<string, number>> {
  const jobs = await prisma.aiJob.findMany({
    where: { projectId, kind: "CHECK_IMPACT", status: "SUCCEEDED", docId: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["docId"],
    select: { docId: true, result: true },
  });
  return new Map(
    jobs.map((job) => {
      const items = (job.result as { items?: { decision: unknown }[] } | null)?.items ?? [];
      return [job.docId!, items.filter((item) => !item.decision).length];
    }),
  );
}

/** How much of each document its latest finished check found covered, as its cases stand now. */
async function coverageByDoc(projectId: string): Promise<Map<string, { covered: number; total: number }>> {
  return new Map(
    [...(await latestCoverage({ projectId }))].map(([docId, { points }]) => [
      docId,
      countCovered(points.map((point) => pointCoverage(point).status)),
    ]),
  );
}

export async function listRequirementDocs(
  projectId: string,
): Promise<RequirementDocDto[]> {
  const [docs, specs, storyboards, iaSources, devRequests, impact, coverage] = await Promise.all([
    prisma.requirementDoc.findMany({
      where: { projectId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        title: true,
        kind: true,
        fileName: true,
        charCount: true,
        version: true,
        folder: true,
        iaManaged: true,
        createdAt: true,
        createdBy: { select: { id: true, name: true } },
        // The latest archived version: whoever replaced it uploaded the current one.
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { replacedAt: true, replacedBy: { select: { id: true, name: true } } },
        },
        _count: { select: { requirements: { where: { status: "ACTIVE" } } } },
      },
    }),
    // Told apart by the converter's first line, without loading the text.
    prisma.requirementDoc.findMany({
      where: { projectId, content: { startsWith: API_SPEC_MARKER } },
      select: { id: true },
    }),
    // Read from the IA template: its rows name a Navigation Path and Next Screen.
    prisma.requirementDoc.findMany({
      where: {
        projectId,
        AND: [{ content: { contains: "\n- Navigation Path" } }, { content: { contains: "\n- Next Screen" } }],
      },
      select: { id: true },
    }),
    iaSourceDocIds(projectId),
    devRequestDocs(projectId),
    openImpactByDoc(projectId),
    coverageByDoc(projectId),
  ]);
  const specIds = new Set(specs.map((spec) => spec.id));
  const storyboardIds = new Set(storyboards.map((doc) => doc.id));
  return docs.map(({ _count, createdAt, versions: [latest], ...doc }) => ({
    ...doc,
    isApiSpec: specIds.has(doc.id),
    hasStoryboard: storyboardIds.has(doc.id),
    iaSource: iaSources.has(doc.id),
    devRequestId: devRequests.get(doc.id)?.id ?? null,
    impactOpen: impact.get(doc.id) ?? null,
    coverage: coverage.get(doc.id) ?? null,
    createdAt: createdAt.toISOString(),
    versionAt: (latest?.replacedAt ?? createdAt).toISOString(),
    versionBy: latest?.replacedBy ?? doc.createdBy,
    requirementCount: _count.requirements,
  }));
}

/**
 * The document's text — its current version, or with `version` an earlier
 * one from its history.
 */
export async function getRequirementDoc(docId: string, version?: number) {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: {
      id: true,
      projectId: true,
      title: true,
      kind: true,
      fileName: true,
      content: true,
      version: true,
    },
  });
  if (!doc) throw notFound("Document");
  if (version === undefined || version === doc.version) return doc;
  const old = await prisma.requirementDocVersion.findUnique({
    where: { docId_version: { docId, version } },
    select: { fileName: true, content: true, version: true },
  });
  if (!old) throw notFound("Version");
  return { ...doc, ...old };
}

/** Put a document in a feature folder, or take it out of one. */
export async function setRequirementDocFolder(docId: string, folder: string | null) {
  return prisma.requirementDoc.update({
    where: { id: docId },
    data: { folder: folder?.trim() || null },
    select: { id: true, folder: true },
  });
}

/**
 * Rename a feature folder: all of the project's documents in it move to the
 * new name — and with them, their requirements under Requirements. A
 * name another folder already has joins the two.
 */
export async function renameRequirementDocFolder(projectId: string, from: string, to: string) {
  const merged = await prisma.requirementDoc.count({ where: { projectId, folder: to } });
  const { count } = await prisma.requirementDoc.updateMany({
    where: { projectId, folder: from },
    data: { folder: to },
  });
  if (count === 0) throw notFound("Folder");
  return { moved: count, merged: from !== to && merged > 0 };
}

/**
 * Every version of a document, newest first: who uploaded each and when.
 *
 * An archived row records who *replaced* it, so a version's uploader is the
 * one who replaced the version before it — and version 1's is the creator.
 */
export async function listRequirementDocVersions(docId: string): Promise<RequirementDocVersionDto[]> {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: {
      version: true,
      fileName: true,
      charCount: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true } },
      versions: {
        orderBy: { version: "asc" },
        select: {
          version: true,
          fileName: true,
          charCount: true,
          replacedAt: true,
          replacedBy: { select: { id: true, name: true } },
        },
      },
    },
  });
  if (!doc) throw notFound("Document");

  const replacing = new Map(doc.versions.map((v) => [v.version + 1, v]));
  const uploaded = (version: number) =>
    version === 1
      ? { at: doc.createdAt, by: doc.createdBy }
      : { at: replacing.get(version)?.replacedAt ?? null, by: replacing.get(version)?.replacedBy ?? null };

  const rows = [
    ...doc.versions.map((v) => ({ ...v, current: false })),
    { version: doc.version, fileName: doc.fileName, charCount: doc.charCount, current: true },
  ];
  return rows
    .map((row) => {
      const { at, by } = uploaded(row.version);
      return {
        version: row.version,
        current: row.current,
        fileName: row.fileName,
        charCount: row.charCount,
        uploadedAt: (at ?? doc.createdAt).toISOString(),
        uploadedBy: by,
      };
    })
    .reverse();
}

/**
 * A document's text as a Markdown file. Only the text is kept, never the
 * upload, so this is what the AI reads rather than the original PDF or Word
 * file — and plain text is already Markdown.
 */
export async function exportRequirementDoc(docId: string, version?: number) {
  const doc = await getRequirementDoc(docId, version);
  const base =
    doc.title.replace(/[^A-Za-z0-9._ -]+/g, "-").replace(/^[-. ]+|[-. ]+$/g, "") || "Document";
  return {
    fileName: `${base}${doc.version > 1 ? ` v${doc.version}` : ""}.md`,
    content: doc.content,
  };
}

/**
 * Replace a document's text with a newer version. The current text is
 * archived first; reading the new text (a separate job) then compares its
 * requirements with the ones the project has.
 */
export async function addRequirementDocVersion(
  docId: string,
  userId: string,
  input: { fileName: string | null; content: string },
) {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { id: true, version: true, fileName: true, content: true, charCount: true },
  });
  if (!doc) throw notFound("Document");
  const content = englishDevRequest(input.content);
  if (doc.content === content) {
    throw badRequest("This text is the same as the current version");
  }
  // Another request as a version of this one would replace its text and
  // compare its requirements with a change they have nothing to do with.
  const held = readDevRequest(doc.content);
  const given = readDevRequest(content);
  if (held && given && held.id !== given.id) {
    throw conflict(
      `This file is ${given.id}, but this document holds ${held.id}. Add it as a new document instead.`,
    );
  }

  const [, updated] = await prisma.$transaction([
    prisma.requirementDocVersion.create({
      data: {
        docId,
        version: doc.version,
        fileName: doc.fileName,
        content: doc.content,
        charCount: doc.charCount,
        replacedById: userId,
      },
    }),
    prisma.requirementDoc.update({
      where: { id: docId },
      data: {
        version: { increment: 1 },
        content,
        charCount: content.length,
        fileName: input.fileName,
      },
      select: { id: true, version: true },
    }),
  ]);
  return updated;
}

/**
 * Take back the latest version: the document gets the text before it, and its
 * requirements go back to how they were before that version was read.
 *
 * - added by it: deleted, with their links to test cases (the cases stay);
 *   one it brought back from removed is removed again.
 * - changed by it: the earlier text returns, and the "requirement changed"
 *   flag it put on their test cases is cleared. The PO verifies them again.
 * - not found by it and since confirmed removed: back in force.
 *
 * What the reading before it found is not kept, so no badges show afterwards.
 *
 * IA versions generated from it are marked so (IaSourceDto.undone): its number
 * goes to the next upload. The IA itself stays; see undoDocVersion.
 */
export async function undoLatestDocVersion(docId: string) {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { version: true, projectId: true },
  });
  if (!doc) throw notFound("Document");
  const earlier = await prisma.requirementDocVersion.findUnique({
    where: { docId_version: { docId, version: doc.version - 1 } },
  });
  if (!earlier) throw badRequest("This document has no earlier version to go back to");
  const reading = await prisma.aiJob.findFirst({
    where: { docId, status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (reading) throw badRequest("This document is being read. Try again once it finishes.");
  const drafting = await prisma.aiJob.findFirst({
    where: { projectId: doc.projectId, kind: "DRAFT_IA", status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (drafting) throw badRequest("The IA is being drafted, perhaps from this version. Try again once it finishes.");

  const uploadedAt = earlier.replacedAt;
  const touched = await prisma.requirement.findMany({
    where: { docId, changedInVersion: doc.version },
    select: { id: true, change: true, previous: true, createdAt: true },
  });

  const created = (row: (typeof touched)[number]) => row.change === "ADDED" && row.createdAt >= uploadedAt;

  await prisma.$transaction(async (tx) => {
    await tx.requirement.deleteMany({ where: { id: { in: touched.filter(created).map((row) => row.id) } } });
    // Codes are unique per document and may have swapped between rows: free
    // them before any takes its old one back. Only these get earlier text
    // back; a MISSING row's `previous` is left from an older reading.
    const recoded = touched.filter(
      (row) => !created(row) && row.previous && (row.change === "CHANGED" || row.change === "ADDED"),
    );
    for (const row of recoded) {
      await tx.requirement.update({ where: { id: row.id }, data: { code: `undo:${row.id}` } });
    }

    for (const row of touched) {
      if (created(row)) continue;
      const before = row.previous as RequirementSnapshot | null;
      const reset = { change: null, changedInVersion: null, previous: Prisma.DbNull, possibleMatchId: null };
      if (row.change === "ADDED") {
        // It was removed before this version found it again.
        await tx.requirement.update({
          where: { id: row.id },
          data: { ...reset, ...(before ? textOf(before) : {}), status: "REMOVED" },
        });
        continue;
      }
      if (row.change === "CHANGED" && before) {
        await tx.requirement.update({ where: { id: row.id }, data: { ...reset, ...textOf(before) } });
        await tx.testCaseRequirement.updateMany({
          where: { requirementId: row.id, requirementChangedAt: { gte: uploadedAt } },
          data: { requirementChangedAt: null },
        });
        continue;
      }
      await tx.requirement.update({
        where: { id: row.id },
        // Only one this version did not find can have been removed since.
        data: { ...reset, ...(row.change === "MISSING" ? { status: "ACTIVE" as const } : {}) },
      });
    }

    await tx.requirementDoc.update({
      where: { id: docId },
      data: {
        version: earlier.version,
        content: earlier.content,
        charCount: earlier.charCount,
        fileName: earlier.fileName,
      },
    });
    await tx.requirementDocVersion.delete({ where: { id: earlier.id } });

    const ias = await tx.iaVersion.findMany({
      where: { projectId: doc.projectId, status: { in: ["APPLIED", "PROPOSED"] } },
      select: { id: true, sources: true },
    });
    for (const ia of ias) {
      const sources = (ia.sources ?? []) as unknown as IaSourceDto[];
      const gone = (source: IaSourceDto) => source.docId === docId && source.version === doc.version;
      if (!sources.some(gone)) continue;
      await tx.iaVersion.update({
        where: { id: ia.id },
        data: {
          sources: sources.map((source) => (gone(source) ? { ...source, undone: true } : source)) as unknown as Prisma.InputJsonArray,
        },
      });
    }
  });

  return { version: earlier.version };
}

/** Its requirements go with it, and so do their links to test cases. The cases stay. */
export async function deleteRequirementDoc(docId: string) {
  await prisma.requirementDoc.delete({ where: { id: docId } });
}

// ---------------------------------------------------------------------------
// Requirements
// ---------------------------------------------------------------------------

export async function listRequirements(
  projectId: string,
): Promise<RequirementDto[]> {
  const [rows, pendingDrafts] = await Promise.all([
    prisma.requirement.findMany({
      where: { projectId },
      // Documents in upload order, then each document's own order.
      orderBy: [{ doc: { createdAt: "asc" } }, { position: "asc" }],
      include: {
        doc: { select: { title: true, version: true } },
        possibleMatch: { select: { id: true, code: true, title: true } },
        verifiedBy: { select: { id: true, name: true } },
        testCases: {
          where: { testCase: { deletedAt: null } },
          select: {
            requirementChangedAt: true,
            testCase: { select: { id: true, tcId: true, status: true } },
          },
          orderBy: { testCase: { tcId: "asc" } },
        },
      },
    }),
    prisma.testCaseDraft.findMany({
      where: { projectId, status: "PENDING" },
      select: { requirementIds: true },
    }),
  ]);

  const pendingByRequirement = new Map<string, number>();
  for (const draft of pendingDrafts) {
    for (const id of draft.requirementIds) {
      pendingByRequirement.set(id, (pendingByRequirement.get(id) ?? 0) + 1);
    }
  }

  return rows.map((row) => {
    // Only what the current version did counts; an older version's change has
    // been read past.
    const change = row.changedInVersion === row.doc.version ? row.change : null;
    return {
      id: row.id,
      code: row.code,
      title: row.title,
      description: row.description,
      acceptanceCriteria: row.acceptanceCriteria,
      openQuestions: row.openQuestions,
      section: row.section,
      docId: row.docId,
      docTitle: row.doc.title,
      docVersion: row.doc.version,
      status: row.status,
      change,
      previous: change === "CHANGED" ? (row.previous as RequirementSnapshot | null) : null,
      possibleMatch: row.possibleMatch,
      testCases: row.testCases.map((link) => ({ ...link.testCase, needsCheck: link.requirementChangedAt !== null })),
      pendingDraftCount: pendingByRequirement.get(row.id) ?? 0,
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      verifiedBy: row.verifiedBy,
    };
  });
}

async function assertCodeFree(docId: string, code: string, exceptId?: string) {
  const clash = await prisma.requirement.findFirst({
    where: { docId, code, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw conflict(`"${code}" is already used in this document`);
}

export async function createRequirement(
  projectId: string,
  docId: string,
  input: RequirementInput,
) {
  const doc = await prisma.requirementDoc.findFirst({
    where: { id: docId, projectId },
    select: { id: true },
  });
  if (!doc) throw notFound("Document");

  const code = input.code.trim();
  await assertCodeFree(docId, code);
  const position = await prisma.requirement.count({ where: { docId } });

  return prisma.requirement.create({
    data: {
      projectId,
      docId,
      code,
      title: input.title.trim(),
      description: input.description ?? null,
      acceptanceCriteria: input.acceptanceCriteria ?? null,
      openQuestions: input.openQuestions ?? null,
      section: input.section ?? null,
      position,
    },
  });
}

/** One requirement's editable fields, as the edit form and Ask AI's edit start from. */
export async function getRequirement(requirementId: string) {
  const requirement = await prisma.requirement.findUnique({
    where: { id: requirementId },
    select: {
      id: true,
      code: true,
      title: true,
      description: true,
      acceptanceCriteria: true,
      openQuestions: true,
      section: true,
    },
  });
  if (!requirement) throw notFound("Requirement");
  return requirement;
}

export async function updateRequirement(
  requirementId: string,
  input: RequirementInput,
) {
  const existing = await prisma.requirement.findUnique({
    where: { id: requirementId },
    select: { docId: true, ...SNAPSHOT_SELECT },
  });
  if (!existing) throw notFound("Requirement");

  const code = input.code.trim();
  await assertCodeFree(existing.docId, code, requirementId);

  const next = {
    code,
    title: input.title.trim(),
    description: input.description ?? null,
    acceptanceCriteria: input.acceptanceCriteria ?? null,
    section: input.section ?? null,
  };
  // What it says changed: the PO confirms the new text. Open questions are
  // QA's notes, not the requirement, so editing them alone keeps it verified.
  const changed = code !== existing.code || !sameRequirementText(existing, next);
  const [updated] = await prisma.$transaction([
    prisma.requirement.update({
      where: { id: requirementId },
      data: {
        ...next,
        openQuestions: input.openQuestions ?? null,
        ...(changed ? { verifiedAt: null, verifiedById: null } : {}),
      },
    }),
    ...(changed ? [flagLinkedCases(prisma, requirementId)] : []),
  ]);
  return updated;
}

/**
 * Its text changed: the test cases that verify it may need updating. Each link
 * says so until the case is edited or QA confirms it still holds.
 */
function flagLinkedCases(client: Pick<Tx, "testCaseRequirement">, requirementId: string) {
  return client.testCaseRequirement.updateMany({
    where: { requirementId },
    data: { requirementChangedAt: new Date() },
  });
}

/**
 * The PO confirms requirements are right — or takes it back. Only
 * requirements still in force; a removed one has nothing to confirm.
 */
export async function verifyRequirements(
  projectId: string,
  userId: string,
  ids: string[],
  verified: boolean,
) {
  const { count } = await prisma.requirement.updateMany({
    where: { projectId, id: { in: ids }, status: "ACTIVE" },
    data: verified ? { verifiedAt: new Date(), verifiedById: userId } : { verifiedAt: null, verifiedById: null },
  });
  return { updated: count };
}

export async function deleteRequirement(requirementId: string) {
  await prisma.requirement.delete({ where: { id: requirementId } });
}

/**
 * QA settling what the latest reading did to a requirement.
 *
 * - keep: one the reading did not find stays in force.
 * - remove / restore: confirm it gone from the document, or bring it back.
 * - merge: this new requirement is the earlier one under a new code. The
 *   earlier row takes this one's code and text, so its id, its links to test
 *   cases and any drafts that cite it carry on; this row goes.
 * - notSame: the possible match is a different requirement.
 */
export async function reviewRequirement(
  requirementId: string,
  action: RequirementReviewInput["action"],
) {
  const row = await prisma.requirement.findUnique({
    where: { id: requirementId },
    select: {
      ...SNAPSHOT_SELECT,
      id: true,
      openQuestions: true,
      position: true,
      changedInVersion: true,
      possibleMatchId: true,
    },
  });
  if (!row) throw notFound("Requirement");

  switch (action) {
    case "keep":
      await prisma.requirement.update({
        where: { id: row.id },
        data: { status: "ACTIVE", change: "UNCHANGED" },
      });
      return;
    case "remove":
      await prisma.requirement.update({
        where: { id: row.id },
        data: { status: "REMOVED", possibleMatchId: null },
      });
      return;
    case "restore":
      await prisma.requirement.update({
        where: { id: row.id },
        data: { status: "ACTIVE" },
      });
      return;
    case "notSame":
      await prisma.requirement.update({
        where: { id: row.id },
        data: { possibleMatchId: null },
      });
      return;
    case "merge": {
      if (!row.possibleMatchId) throw badRequest("There is nothing to merge this requirement with");
      const earlier = await prisma.requirement.findUnique({
        where: { id: row.possibleMatchId },
        select: { ...SNAPSHOT_SELECT, id: true },
      });
      if (!earlier) throw notFound("Requirement");
      await prisma.$transaction(async (tx) => {
        const links = await tx.testCaseRequirement.findMany({
          where: { requirementId: row.id },
          select: { testCaseId: true },
        });
        // Delete first: the earlier row is about to take this one's code.
        await tx.requirement.delete({ where: { id: row.id } });
        if (links.length) {
          await tx.testCaseRequirement.createMany({
            data: links.map((link) => ({ testCaseId: link.testCaseId, requirementId: earlier.id })),
            skipDuplicates: true,
          });
        }
        await tx.requirement.update({
          where: { id: earlier.id },
          data: {
            ...textOf(row),
            openQuestions: row.openQuestions,
            position: row.position,
            status: "ACTIVE",
            change: sameRequirementText(earlier, row) && earlier.code === row.code ? "UNCHANGED" : "CHANGED",
            changedInVersion: row.changedInVersion,
            previous: snapshotOf(earlier),
            // New text needs the PO again; the same text keeps what they confirmed.
            ...(sameRequirementText(earlier, row) && earlier.code === row.code ? {} : { verifiedAt: null, verifiedById: null }),
          },
        });
        if (!sameRequirementText(earlier, row) || earlier.code !== row.code) {
          await flagLinkedCases(tx, earlier.id);
        }
      });
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Reading a document into requirements
// ---------------------------------------------------------------------------

export type ExtractedRequirement = {
  code: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  openQuestions?: string;
  section?: string;
};

const SNAPSHOT_SELECT = {
  code: true,
  title: true,
  section: true,
  description: true,
  acceptanceCriteria: true,
} as const;

function snapshotOf(row: RequirementSnapshot): Prisma.InputJsonObject {
  return {
    code: row.code,
    title: row.title,
    section: row.section,
    description: row.description,
    acceptanceCriteria: row.acceptanceCriteria,
  };
}

function textOf(item: RequirementSnapshot) {
  return {
    code: item.code,
    title: item.title,
    section: item.section,
    description: item.description,
    acceptanceCriteria: item.acceptanceCriteria,
  };
}

type KnownRequirement = RequirementSnapshot & {
  id: string;
  status: RequirementStatus;
  change: RequirementChange | null;
  changedInVersion: number | null;
};

export type ReadingTally = {
  added: number;
  changed: number;
  unchanged: number;
  missing: number;
  /** New requirements that may be an earlier one under a new code. */
  toConfirm: number;
};

/**
 * Save what a reading of a document finds, part by part, and compare it with
 * what the project already had.
 *
 * A requirement is the same one when its code matches; failing that, when its
 * text is clearly the closest (utils/requirement-match.ts). A merely likely
 * match is saved as new with `possibleMatchId` for QA to settle — guessing
 * wrong would move test cases onto the wrong requirement. Links to test cases
 * hang on the row, so updating in place keeps them. One whose code is still in
 * the document (`expect`, or found later) is itself, never another's match.
 *
 * Every requirement the reading touches is marked against the document's
 * current version: ADDED, CHANGED (with the text it had before), UNCHANGED.
 * `finish` marks the ones it never found MISSING — they stay in force until QA
 * confirms them removed. Reading the same version again keeps the changes the
 * first reading found, so a re-read does not hide them.
 */
export async function startRequirementReading(docId: string) {
  const doc = await prisma.requirementDoc.findUnique({
    where: { id: docId },
    select: { projectId: true, version: true },
  });
  if (!doc) throw notFound("Document");
  const { projectId, version } = doc;

  const known: KnownRequirement[] = await prisma.requirement.findMany({
    where: { docId },
    orderBy: { position: "asc" },
    select: {
      ...SNAPSHOT_SELECT,
      id: true,
      status: true,
      change: true,
      changedInVersion: true,
    },
  });
  // A document read for the first time has nothing to compare against.
  const comparing = known.length > 0;
  const matched = new Set<string>();
  const expected = new Set<string>();
  /** New requirements saved with a question, and the earlier one each may be. */
  const asked: { id: string; possibleMatchId: string }[] = [];
  const tally: ReadingTally = { added: 0, changed: 0, unchanged: 0, missing: 0, toConfirm: 0 };

  /** Codes about to be saved, so that none of them is taken for one gone from the document. */
  function expect(codes: string[]) {
    for (const code of codes) expected.add(code);
  }

  async function save(item: ExtractedRequirement, position: number) {
    const text: RequirementSnapshot = {
      code: item.code,
      title: item.title,
      section: item.section ?? null,
      description: item.description ?? null,
      acceptanceCriteria: item.acceptanceCriteria ?? null,
    };

    let match = known.find((row) => row.code === item.code);
    let possibleMatchId: string | null = null;
    if (match && matched.has(match.id)) return;
    if (!match) {
      const verdict = findMatch(
        text,
        known.filter((row) => row.status === "ACTIVE" && !matched.has(row.id) && !expected.has(row.code)),
      );
      if (verdict.kind === "same") match = verdict.candidate;
      if (verdict.kind === "ask") possibleMatchId = verdict.candidate.id;
    }

    if (!match) {
      const { id } = await prisma.requirement.create({
        select: { id: true },
        data: {
          ...text,
          openQuestions: item.openQuestions ?? null,
          position,
          docId,
          projectId,
          change: comparing ? "ADDED" : null,
          changedInVersion: comparing ? version : null,
          possibleMatchId,
        },
      });
      if (comparing) tally.added += 1;
      if (possibleMatchId) asked.push({ id, possibleMatchId });
      return;
    }

    matched.add(match.id);
    // Matched by its text under another code: keep the old code if the new
    // one belongs to a different requirement of this document.
    const code = known.some((row) => row.code === item.code && row.id !== match.id) ? match.code : item.code;
    const next = { ...text, code };
    const before = snapshotOf(match);
    const differs = code !== match.code || !sameRequirementText(match, next);
    const rereadOfThisVersion = match.changedInVersion === version;
    const keepEarlierFinding =
      rereadOfThisVersion && (match.change === "ADDED" || match.change === "CHANGED");

    const change: RequirementChange | null = keepEarlierFinding
      ? match.change
      : match.status === "REMOVED"
        ? "ADDED"
        : differs
          ? "CHANGED"
          : "UNCHANGED";

    // Later parts look codes up here, so it has to know this one moved.
    match.code = code;
    await prisma.requirement.update({
      where: { id: match.id },
      data: {
        ...next,
        openQuestions: item.openQuestions ?? null,
        position,
        status: "ACTIVE",
        change,
        changedInVersion: version,
        ...(keepEarlierFinding ? {} : { previous: differs ? before : Prisma.DbNull }),
        // Its text changed: the PO confirms the new one.
        ...(differs ? { verifiedAt: null, verifiedById: null } : {}),
      },
    });
    // A re-read of the same version found nothing new; its cases were flagged
    // by the first reading, and may have been updated since.
    if (differs && !keepEarlierFinding) await flagLinkedCases(prisma, match.id);
    if (change === "ADDED") tally.added += 1;
    else if (change === "CHANGED") tally.changed += 1;
    else tally.unchanged += 1;
  }

  async function finish(): Promise<ReadingTally> {
    // The earlier one turned up in a later part: they are two requirements.
    const settled = asked.filter((row) => matched.has(row.possibleMatchId));
    if (settled.length) {
      await prisma.requirement.updateMany({
        where: { id: { in: settled.map((row) => row.id) } },
        data: { possibleMatchId: null },
      });
    }
    tally.toConfirm = asked.length - settled.length;
    const unseen = known.filter((row) => row.status === "ACTIVE" && !matched.has(row.id));
    if (unseen.length) {
      await prisma.requirement.updateMany({
        where: { id: { in: unseen.map((row) => row.id) } },
        data: { change: "MISSING", changedInVersion: version },
      });
    }
    tally.missing = unseen.length;
    return tally;
  }

  /** What the document had before, for telling the AI which codes to reuse. */
  const previous = known.filter((row) => row.status === "ACTIVE");

  return { version, previous, expect, save, finish };
}
