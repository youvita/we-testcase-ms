import { prisma } from "@/lib/prisma";
import { canAnswerPo } from "@/lib/permissions";
import { notFound } from "@/lib/api";

/**
 * A project's requirements, drafts and PO questions as text, for Ask AI on
 * the Requirements page (services/assistant.service.ts): "which F2
 * requirements have no test case?", "what is still blocking verification?".
 */

/** Past this, the snapshot leaves out descriptions, steps and replies. */
const FULL_CONTEXT_CHARS = 180_000;

const clip = (text: string | null | undefined, max: number) => {
  const value = (text ?? "").trim();
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max)}…` : value;
};

const indent = (text: string, pad = "    ") => text.replace(/\n/g, `\n${pad}`);

const day = (date: Date | null | undefined) => (date ? date.toISOString().slice(0, 10) : "");

async function loadSnapshot(projectId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { name: true, description: true },
  });
  if (!project) throw notFound("Project");

  const [docs, requirements, drafts] = await Promise.all([
    prisma.requirementDoc.findMany({
      where: { projectId },
      orderBy: [{ folder: "asc" }, { createdAt: "asc" }],
      select: { id: true, title: true, kind: true, version: true, folder: true },
    }),
    prisma.requirement.findMany({
      where: { projectId },
      orderBy: [{ docId: "asc" }, { position: "asc" }],
      select: {
        id: true,
        code: true,
        title: true,
        description: true,
        acceptanceCriteria: true,
        openQuestions: true,
        section: true,
        status: true,
        change: true,
        docId: true,
        verifiedAt: true,
        verifiedBy: { select: { name: true } },
        testCases: {
          select: {
            requirementChangedAt: true,
            testCase: { select: { tcId: true, title: true, status: true, deletedAt: true } },
          },
        },
        poQuestions: {
          orderBy: { createdAt: "asc" },
          select: {
            body: true,
            answeredAt: true,
            resolvedAt: true,
            asker: { select: { name: true } },
            replies: {
              orderBy: { createdAt: "asc" },
              select: { body: true, author: { select: { name: true, role: true } } },
            },
          },
        },
      },
    }),
    prisma.testCaseDraft.findMany({
      where: { projectId, status: "PENDING" },
      orderBy: { createdAt: "asc" },
      select: {
        title: true,
        moduleName: true,
        subModule: true,
        preconditions: true,
        steps: true,
        expectedResult: true,
        openQuestions: true,
        testType: true,
        polarity: true,
        priority: true,
        requirementIds: true,
        poQuestions: {
          orderBy: { createdAt: "asc" },
          select: {
            body: true,
            answeredAt: true,
            resolvedAt: true,
            asker: { select: { name: true } },
            replies: {
              orderBy: { createdAt: "asc" },
              select: { body: true, author: { select: { name: true, role: true } } },
            },
          },
        },
      },
    }),
  ]);

  return { project, docs, requirements, drafts };
}

type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>;
type Question = Snapshot["requirements"][number]["poQuestions"][number];

function questionLines(questions: Question[], full: boolean): string[] {
  return questions.map((question) => {
    const state = question.resolvedAt ? "resolved" : question.answeredAt ? "answered, open" : "waiting for the PO";
    const lines = [`PO question by ${question.asker.name} (${state}): ${clip(question.body, 600)}`];
    if (full) {
      for (const reply of question.replies) {
        lines.push(`  ↳ ${reply.author.name}${canAnswerPo(reply.author.role) ? " (PO)" : ""}: ${clip(reply.body, 600)}`);
      }
    } else if (question.replies.length) {
      lines.push(`  ↳ ${question.replies.length} repl${question.replies.length === 1 ? "y" : "ies"}`);
    }
    return lines.join("\n");
  });
}

function render(snapshot: Snapshot, full: boolean): string {
  const { project, docs, requirements, drafts } = snapshot;
  const active = requirements.filter((req) => req.status === "ACTIVE");
  const codeById = new Map(requirements.map((req) => [req.id, req.code]));
  const out: string[] = [];

  out.push(`Project: ${project.name}${project.description ? ` — ${clip(project.description, 400)}` : ""}`);
  out.push(
    `Totals: ${active.length} active requirements, ` +
      `${active.filter((req) => req.verifiedAt).length} verified, ` +
      `${active.filter((req) => req.testCases.some((link) => !link.testCase.deletedAt)).length} covered by a test case, ` +
      `${active.filter((req) => req.openQuestions?.trim()).length} with open questions, ` +
      `${drafts.length} drafts waiting for review.`,
  );

  for (const doc of docs) {
    const rows = requirements.filter((req) => req.docId === doc.id);
    out.push("");
    out.push(`=== Document: ${doc.title} (${doc.kind}, version ${doc.version}${doc.folder ? `, folder "${doc.folder}"` : ""}) — ${rows.length} requirements ===`);
    let section: string | null = null;
    for (const req of rows) {
      if ((req.section ?? "") !== (section ?? "")) {
        section = req.section;
        if (section) out.push(`-- Section: ${clip(section, 200)}`);
      }
      const cases = req.testCases.filter((link) => !link.testCase.deletedAt);
      const flags = [
        req.status === "REMOVED" ? "REMOVED from the document" : null,
        req.verifiedAt
          ? `verified by ${req.verifiedBy?.name ?? "the PO"} on ${day(req.verifiedAt)}`
          : "NOT verified",
        req.change && req.change !== "UNCHANGED" ? `latest reading: ${req.change}` : null,
      ].filter(Boolean);
      out.push(`[${req.code}] (id ${req.id}) ${req.title} — ${flags.join("; ")}`);
      if (full && req.description) out.push(`    Description: ${indent(clip(req.description, 1500))}`);
      if (full && req.acceptanceCriteria) out.push(`    Acceptance criteria: ${indent(clip(req.acceptanceCriteria, 1500))}`);
      if (req.openQuestions?.trim()) out.push(`    Open questions: ${indent(clip(req.openQuestions, full ? 1500 : 400))}`);
      out.push(
        cases.length
          ? `    Test cases: ${cases
              .map(
                (link) =>
                  `${link.testCase.tcId} "${clip(link.testCase.title, 120)}" (${link.testCase.status}${link.requirementChangedAt ? ", requirement changed since linked" : ""})`,
              )
              .join("; ")}`
          : "    Test cases: none",
      );
      for (const line of questionLines(req.poQuestions, full)) out.push(`    ${indent(line)}`);
    }
  }

  out.push("");
  out.push(`=== Review drafts (pending, ${drafts.length}) ===`);
  drafts.forEach((draft, index) => {
    const codes = draft.requirementIds.map((id) => codeById.get(id)).filter(Boolean);
    out.push(
      `Draft #${index + 1}: ${draft.title} — module ${draft.moduleName}${draft.subModule ? ` / ${draft.subModule}` : ""}; ` +
        `${draft.testType}${draft.polarity ? `, ${draft.polarity}` : ""}, ${draft.priority}; for ${codes.length ? codes.join(", ") : "no requirement"}`,
    );
    if (full && draft.preconditions) out.push(`    Preconditions: ${indent(clip(draft.preconditions, 800))}`);
    if (full && draft.steps) out.push(`    Steps: ${indent(clip(draft.steps, 1500))}`);
    if (full && draft.expectedResult) out.push(`    Expected: ${indent(clip(draft.expectedResult, 1000))}`);
    if (draft.openQuestions?.trim()) out.push(`    Open questions: ${indent(clip(draft.openQuestions, full ? 1000 : 300))}`);
    for (const line of questionLines(draft.poQuestions, full)) out.push(`    ${indent(line)}`);
  });

  return out.join("\n");
}

/** The project as text for the model, cut down when it would be too long. */
export async function buildChatContext(projectId: string): Promise<string> {
  const snapshot = await loadSnapshot(projectId);
  const full = render(snapshot, true);
  return full.length <= FULL_CONTEXT_CHARS ? full : render(snapshot, false);
}
