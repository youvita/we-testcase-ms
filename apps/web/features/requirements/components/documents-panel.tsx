"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  ArrowUpDown,
  Check,
  ChevronDown,
  Braces,
  ChevronRight,
  Clock,
  Download,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderInput,
  GitCompare,
  History,
  Workflow,
  Info,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Sparkles,
  X,
  Trash2,
  Undo2,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { IaGoBackButton, IaOutdatedText } from "@/features/ia/components/ia-outdated";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { PaginationControls } from "@/components/shared/pagination-controls";
import {
  REQUIREMENT_DOC_KINDS,
  type AiJobDto,
  type IaDto,
  type IaUndoEffectDto,
  type RequirementDocDto,
  type RequirementDocKind,
  type RequirementDocVersionDto,
} from "@wetestcase/dto";
import { SCROLL_BOX } from "@/components/ui/table";
import { withBasePath } from "@/lib/base-path";
import { cn } from "@/lib/utils";
import { iaTargetVersion, versionDiffers } from "@/utils/ia-sheet";
import { useClientPagination } from "@/hooks/use-client-pagination";
import { api, downloadFile, errorMessage } from "@/utils/api-client";
import { formatRelative } from "@/utils/format";
import { isDevRequestName } from "@/utils/dev-request";
import { kindNamedIn } from "@/utils/document-kind";

import type { StartAi } from "./requirements-workspace";
import { StoryboardDialog } from "./storyboard-dialog";
import { IaDraftDialog, draftableDocs } from "@/features/ia/components/ia-draft-dialog";

/** As utils/document-text.ts takes them: PRD and FRD, the IA, and API specs. */
const ACCEPT = ".pdf,.docx,.md,.markdown,.xlsx,.xls,.json,.yaml,.yml";
/** Swagger / OpenAPI specs and Postman collections come as JSON or YAML. */
const isSpecFile = (name: string) => /\.(json|ya?ml)$/i.test(name);

/** What to know about the file just chosen, by its type; nothing for most. */
function fileHint(name: string): string | null {
  if (isSpecFile(name))
    return "Each endpoint becomes its own section with its fields, responses and checks — reading it gives one requirement per endpoint. Variable values and credentials are not copied.";
  if (/\.xlsx$/i.test(name))
    return "Save the sheet in Excel before uploading: formula cells such as the IA template's Item IDs are read as Excel last saved them.";
  if (/\.pdf$/i.test(name)) return "A scanned PDF has no text to read; if nothing is found, export the original document instead.";
  return null;
}

const FOLDER_HELP =
  "Keeps one feature's documents together, e.g. its PRD and FRD under \"Billing\". The Documents and Requirements lists are grouped by folder. Leave it empty if you don't need it.";

const KIND_LABELS: Record<RequirementDocKind, string> = { PRD: "PRD", FRD: "FRD", OTHER: "Other spec" };

/** The types a PDF, Word, Markdown or pasted document can be given on upload. */
const CHOOSABLE_KINDS = ["PRD", "FRD"] as const;

/**
 * A file whose type is not chosen: an API spec, or a spreadsheet that is not
 * the IA template (an API spec in columns, or a requirements list). It is read
 * straight into requirements, so it goes up as Other. Null for a PDF, Word or
 * Markdown file, whose type decides whether it is background (PRD) or generates the IA (FRD).
 */
function fixedKind(name: string): { label: string; hint: string } | null {
  if (isSpecFile(name)) return { label: "API spec", hint: "An API spec: each endpoint becomes a requirement." };
  if (/\.xlsx?$/i.test(name)) {
    return {
      label: "Spreadsheet",
      hint: "Read straight into requirements: an API spec in columns gives one per endpoint, a requirements list one per row.",
    };
  }
  return null;
}

/** Codes and numbers in a title by value: DR-9 before DR-10. */
const byTitle = (a: RequirementDocDto, b: RequirementDocDto) =>
  a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });

/** The orders the list can be in; the first is the default. Applied within each folder. */
const DOC_SORTS = {
  oldest: { label: "Oldest first", compare: (a, b) => a.createdAt.localeCompare(b.createdAt) },
  newest: { label: "Newest first", compare: (a, b) => b.createdAt.localeCompare(a.createdAt) },
  updated: { label: "Recently updated", compare: (a, b) => b.versionAt.localeCompare(a.versionAt) },
  title: { label: "Title A → Z", compare: byTitle },
  "title-desc": { label: "Title Z → A", compare: (a, b) => byTitle(b, a) },
} satisfies Record<string, { label: string; compare: (a: RequirementDocDto, b: RequirementDocDto) => number }>;

type DocSort = keyof typeof DOC_SORTS;

const isDocSort = (value: string | null): value is DocSort => value !== null && Object.hasOwn(DOC_SORTS, value);

/** A check of a document: running, or waiting behind the person's other AI jobs. */
export type CheckState = "waiting" | "running";

const WAITING = "Waiting for its turn";

function CheckIcon({ state, idle: Idle }: { state: CheckState | undefined; idle: LucideIcon }) {
  if (state === "running") return <Loader2 className="mr-2 size-4 animate-spin" />;
  const Icon = state === "waiting" ? Clock : Idle;
  return <Icon className="mr-2 size-4" />;
}

export function DocumentsPanel({
  projectId,
  projectVersion,
  docs,
  canManage,
  activeDocIds,
  impactChecks,
  hasTestCases,
  onOpenImpact,
  coverageChecks,
  onOpenCoverage,
  startAi,
  onIaImported,
  hasIa,
  onOpenIa,
  drafting,
  generateRequest,
  onGenerateRequestHandled,
  outdatedSources,
  iaGoBackTo,
  iaProposalWaiting = false,
  iaChangesWaiting = 0,
}: {
  projectId: string;
  projectVersion: string | null;
  docs: RequirementDocDto[];
  canManage: boolean;
  /** Being read into requirements now. */
  activeDocIds: Set<string>;
  /** Being checked against the test cases now. */
  impactChecks: Map<string, CheckState>;
  hasTestCases: boolean;
  /** Open what a document changes about the test cases. */
  onOpenImpact: (docId: string) => void;
  /** Documents whose test coverage is being checked. */
  coverageChecks: Map<string, CheckState>;
  /** Open which test cases check each point of a document. */
  onOpenCoverage: (docId: string) => void;
  startAi: StartAi;
  /** An IA template was uploaded here and imported on the IA page instead. */
  onIaImported: () => void;
  /** The project has an IA, applied or proposed: an FRD for it goes through the IA. */
  hasIa: boolean;
  onOpenIa: () => void;
  /** The AI is generating the IA right now. */
  drafting: boolean;
  /** Asked from the IA page to (re)generate it: opens the dialog. A new object each time. */
  generateRequest?: object | null;
  /** The dialog it opened was closed: the request is spent. */
  onGenerateRequestHandled?: () => void;
  /** Documents the IA was generated from that are at another version since. */
  outdatedSources: IaDto["outdatedSources"];
  /** The IA version from before an undone document version, when it can go back. */
  iaGoBackTo: number | null;
  /** An IA proposal waits for review: another draft cannot start until it is dealt with. */
  iaProposalWaiting?: boolean;
  /** How many changes that proposal makes. */
  iaChangesWaiting?: number;
}) {
  const router = useRouter();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [newVersionOf, setNewVersionOf] = useState<RequirementDocDto | null>(null);
  const [viewing, setViewing] = useState<{ doc: RequirementDocDto; version?: number } | null>(null);
  const [moving, setMoving] = useState<RequirementDocDto | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [history, setHistory] = useState<RequirementDocDto | null>(null);
  const [storyboardOf, setStoryboardOf] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<RequirementDocDto | null>(null);
  const [generateOpen, setGenerateOpen] = useState(false);
  // Starts empty: the panel mounts with the request already made when the IA page sends you here.
  const [seenGenerateRequest, setSeenGenerateRequest] = useState<object | null | undefined>(null);
  if (generateRequest !== seenGenerateRequest) {
    setSeenGenerateRequest(generateRequest);
    if (generateRequest) setGenerateOpen(true);
  }
  const canGenerate = draftableDocs(docs).some((doc) => doc.kind === "PRD" || doc.kind === "FRD");
  /** An IA source whose earlier-read requirements are about to be removed. */
  const [dedupe, setDedupe] = useState<RequirementDocDto | null>(null);
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState<RequirementDocKind | "all">("all");
  const [readFilter, setReadFilter] = useState<"all" | "read" | "unread">("all");

  // In the URL, so it survives a reload and switching tabs. Next keeps
  // useSearchParams in step with replaceState, without asking the server again.
  const sortParam = useSearchParams().get("docSort");
  const sort: DocSort = isDocSort(sortParam) ? sortParam : "oldest";
  function setSort(next: string) {
    const url = new URL(window.location.href);
    if (next === "oldest") url.searchParams.delete("docSort");
    else url.searchParams.set("docSort", next);
    window.history.replaceState(null, "", url);
  }

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return docs.filter((doc) => {
      if (kindFilter !== "all" && doc.kind !== kindFilter) return false;
      // In use: read into requirements, or in the IA (its source, or the IA's own document).
      const used = doc.requirementCount > 0 || doc.iaSource || doc.iaManaged;
      if (readFilter === "read" && !used) return false;
      if (readFilter === "unread" && used) return false;
      if (!term) return true;
      return [doc.title, doc.fileName, doc.createdBy.name, doc.folder]
        .filter(Boolean)
        .some((text) => text!.toLowerCase().includes(term));
    });
  }, [docs, search, kindFilter, readFilter]);


  // The project's feature folders, for picking one.
  const folders = useMemo(
    () => [...new Set(docs.map((doc) => doc.folder).filter((f): f is string => Boolean(f)))].sort((a, b) => a.localeCompare(b)),
    [docs],
  );
  // Once any document is in a folder, the list is by folder — each feature's
  // documents together, with when the feature last changed. Otherwise flat.
  const grouped = folders.length > 0;
  // Paged in folder order, so a folder's documents stay together; "No folder" last.
  const ordered = useMemo(() => {
    const sorted = [...visible].sort(DOC_SORTS[sort].compare);
    if (!grouped) return sorted;
    const rank = (doc: RequirementDocDto) => (doc.folder ? `0${doc.folder.toLowerCase()}` : "1");
    // Stable: within a folder, documents keep the chosen order.
    return sorted.sort((a, b) => rank(a).localeCompare(rank(b)));
  }, [visible, grouped, sort]);
  const paging = useClientPagination(ordered, `${search}|${kindFilter}|${readFilter}|${sort}`);
  // A folder's count and last update cover all its documents, not just this page's.
  const folderStats = useMemo(() => {
    const stats = new Map<string, { count: number; updatedAt: string }>();
    for (const doc of visible) {
      const key = doc.folder ?? "";
      const current = stats.get(key) ?? { count: 0, updatedAt: "" };
      stats.set(key, {
        count: current.count + 1,
        updatedAt: doc.versionAt > current.updatedAt ? doc.versionAt : current.updatedAt,
      });
    }
    return stats;
  }, [visible]);
  const groups = useMemo(() => {
    const byFolder = new Map<string, RequirementDocDto[]>();
    for (const doc of paging.pageItems) {
      const key = doc.folder ?? "";
      byFolder.set(key, [...(byFolder.get(key) ?? []), doc]);
    }
    return [...byFolder.entries()].map(([folder, items]) => ({
      folder,
      items,
      count: folderStats.get(folder)?.count ?? items.length,
      updatedAt: folderStats.get(folder)?.updatedAt ?? "",
    }));
  }, [paging.pageItems, folderStats]);
  const searching = search.trim() !== "";

  function extract(docId: string) {
    return startAi(() =>
      api.post<AiJobDto>(`/api/requirement-docs/${docId}/extract`),
    );
  }

  async function removeDuplicates() {
    if (!dedupe) return;
    try {
      const { removed } = await api.delete<{ removed: number }>(`/api/requirement-docs/${dedupe.id}/requirements`);
      toast.success(`Removed ${removed} requirement${removed === 1 ? "" : "s"} read from "${dedupe.title}"`, {
        description: "The IA's items cover them now.",
      });
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  }

  /** Read one just uploaded or changed, then check a development request against the test cases. */
  async function readAndCheck(docId: string, read: boolean, check: boolean) {
    // Not both when the first could not start: they fail for the same reason.
    if (read && !(await extract(docId))) return;
    if (check) await startAi(() => api.post<AiJobDto>(`/api/requirement-docs/${docId}/impact`, {}));
  }

  /**
   * After an upload. A development request is one change, not a product to
   * build an IA from: without an IA it is read directly, and either way it is
   * checked against the test cases there are. Any other FRD starts the IA generating at once from what the
   * IA has not taken in — it waits as a proposal, applied only once reviewed.
   * Other specs and API specs are read into requirements directly.
   */
  function afterUpload(uploaded: Uploaded[]) {
    router.refresh();
    const known = (id: string) => docs.find((doc) => doc.id === id);
    // A new version of an FRD read directly is read again and compared, as before.
    const readDirectly = (id: string) => !known(id)?.iaSource && (known(id)?.requirementCount ?? 0) > 0;
    const isRequest = (doc: Uploaded) => doc.kind !== "PRD" && (doc.devRequest || Boolean(known(doc.id)?.devRequestId));
    const readsNow = (doc: Uploaded) =>
      doc.kind === "OTHER" || (doc.kind === "FRD" && (readDirectly(doc.id) || (isRequest(doc) && !hasIa)));
    // One after another: each waits its turn on the server, in this order.
    void (async () => {
      for (const doc of uploaded) await readAndCheck(doc.id, readsNow(doc), isRequest(doc) && hasTestCases);
    })();

    const forIa = uploaded.filter((doc) => (doc.kind === "FRD" || doc.kind === "PRD") && !readsNow(doc));
    if (!forIa.length) return;
    // A PRD alone is only background: the FRDs say what the IA holds.
    if (!forIa.some((doc) => doc.kind === "FRD")) {
      if (hasIa) {
        toast.message("Regenerate the IA to take in this PRD", {
          description: "A PRD is background: the IA's items come from the FRDs.",
          action: { label: "Regenerate IA", onClick: () => setGenerateOpen(true) },
        });
      }
      return;
    }
    if (iaProposalWaiting) {
      toast.message("Not generated: an IA proposal is waiting", {
        description: "Apply or discard it first, then Regenerate IA to take in this FRD.",
        action: { label: "Open IA", onClick: () => onOpenIa?.() },
      });
      return;
    }
    // What the IA has not taken in yet, as Generate IA would tick it.
    const outdated = new Set(outdatedSources.map((source) => source.docId));
    const fresh = draftableDocs(docs).filter(
      (doc) =>
        outdated.has(doc.id) ||
        (!doc.iaSource && (doc.kind === "PRD" || (doc.kind === "FRD" && doc.requirementCount === 0))),
    );
    const docIds = [...new Set([...forIa.map((doc) => doc.id), ...fresh.map((doc) => doc.id)])];
    void startAi(() => api.post<AiJobDto>(`/api/projects/${projectId}/ia/draft`, { docIds })).then((started) => {
      if (started) {
        toast.message(hasIa ? "Updating the IA from the new FRD" : "Generating the IA", {
          description: "It waits under IA for you to review; nothing changes until you apply it.",
        });
      }
    });
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await api.delete(`/api/requirement-docs/${deleting.id}`);
      toast.success(`Deleted "${deleting.title}"`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  }

  /** Read into requirements here rather than through the IA: not a PRD, the IA's own document or an IA source. */
  const readsDirectly = (doc: RequirementDocDto) => doc.kind !== "PRD" && !doc.iaManaged && !doc.iaSource;

  function renderDoc(doc: RequirementDocDto) {
    const reading = activeDocIds.has(doc.id);
    /** Works out the coverage too, so while it goes one button stands for both. */
    const checking = impactChecks.get(doc.id);
    /** Its own button for a development request or a check with suggestions left; the ⋯ menu has it for the rest. */
    const canCheck = canManage && doc.kind !== "PRD" && !doc.iaManaged && (hasTestCases || doc.impactOpen !== null);
    const showImpact = canCheck && (doc.devRequestId !== null || checking !== undefined || (doc.impactOpen ?? 0) > 0);
    const covering = coverageChecks.get(doc.id);
    const canCover = canManage && doc.kind !== "PRD" && !doc.iaManaged && (hasTestCases || doc.coverage !== null);
    const showCoverage =
      canCover && !checking && (doc.devRequestId !== null || covering !== undefined || doc.coverage !== null);
    return (
      <div key={doc.id} className="flex items-center gap-3 px-4 py-3">
        <FileText className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium">{doc.title}</span>
            <Badge variant="outline">{doc.iaManaged ? "IA" : doc.kind}</Badge>
            {doc.version > 1 && <Badge variant="secondary">v{doc.version}</Badge>}
            {doc.iaSource && <Badge variant="secondary">Used for the IA</Badge>}
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {doc.fileName ?? "Pasted text"} ·{" "}
            {Math.round(doc.charCount / 1000)}k characters ·{" "}
            {doc.iaManaged
              ? `written from the applied IA · ${doc.requirementCount} requirements`
              : doc.kind === "PRD"
              ? `background for drafting${doc.requirementCount > 0 ? ` · ${doc.requirementCount} requirements read earlier` : ""}`
              : doc.iaSource
                ? `in the IA${doc.requirementCount > 0 ? ` · ${doc.requirementCount} requirements read earlier` : ""}`
                : doc.kind === "FRD" && doc.requirementCount === 0
                  ? "not in the IA yet"
                  : `${doc.requirementCount} requirements`}{" "}
            ·{" "}
            {doc.version > 1
              ? `v${doc.version} uploaded by ${doc.versionBy?.name ?? "someone"} ${formatRelative(doc.versionAt)}`
              : `added by ${doc.createdBy.name} ${formatRelative(doc.createdAt)}`}
          </p>
        </div>

        {doc.iaManaged && onOpenIa && (
          <Button size="sm" onClick={onOpenIa}>
            <FileSpreadsheet className="mr-2 size-4" />
            Open IA
          </Button>
        )}

        {doc.hasStoryboard && (
          <Button size="sm" variant="outline" onClick={() => setStoryboardOf(doc.id)}>
            <Workflow className="mr-2 size-4" />
            Storyboard
          </Button>
        )}

        {canManage && doc.iaSource && doc.requirementCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="border-status-blocked/40 text-status-blocked"
            title={`Read into ${doc.requirementCount} requirements before the IA used it: they repeat the IA's items.`}
            onClick={() => setDedupe(doc)}
          >
            Remove {doc.requirementCount} duplicate requirement{doc.requirementCount === 1 ? "" : "s"}
          </Button>
        )}

        {showCoverage && (
          <Button
            size="sm"
            variant="outline"
            title="Each point of this document and the test cases that check it"
            onClick={() => onOpenCoverage(doc.id)}
          >
            <CheckIcon state={covering} idle={ListChecks} />
            {covering
              ? covering === "waiting"
                ? WAITING
                : "Checking coverage…"
              : doc.coverage
                ? `Coverage ${doc.coverage.covered}/${doc.coverage.total}`
                : "Coverage"}
          </Button>
        )}

        {showImpact && (
          <Button
            size="sm"
            variant={!checking && (doc.impactOpen ?? 0) > 0 ? "default" : "outline"}
            title={
              checking === "waiting"
                ? "Your AI jobs run one at a time. This check starts when the ones before it finish."
                : "Which test cases this document changes, makes obsolete or still needs"
            }
            onClick={() => onOpenImpact(doc.id)}
          >
            <CheckIcon state={checking} idle={GitCompare} />
            {checking
              ? checking === "waiting"
                ? WAITING
                : "Checking coverage and impact…"
              : (doc.impactOpen ?? 0) > 0
                ? `Review impact (${doc.impactOpen})`
                : doc.impactOpen === 0
                  ? "Impact reviewed"
                  : "Check impact"}
          </Button>
        )}

        {/* An FRD goes into the IA (Generate IA); reading it directly is in its ⋯ menu. One read directly before keeps Read again. */}
        {canManage && readsDirectly(doc) && (doc.kind !== "FRD" || doc.requirementCount > 0) && (
          <Button
            size="sm"
            variant={doc.requirementCount === 0 ? "default" : "outline"}
            disabled={reading}
            onClick={() => void extract(doc.id)}
          >
            {reading ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <Sparkles className="mr-2 size-4" />
            )}
            {reading
              ? "Reading…"
              : doc.requirementCount === 0
                ? "Read requirements"
                : "Read again"}
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" aria-label="Document actions">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setViewing({ doc })}>
              <Eye className="mr-2 size-4" />
              View text
            </DropdownMenuItem>
            {canManage && readsDirectly(doc) && doc.kind === "FRD" && doc.requirementCount === 0 && (
              <DropdownMenuItem disabled={reading} onSelect={() => void extract(doc.id)}>
                <Sparkles className="mr-2 size-4" />
                Read requirements directly (not into the IA)
              </DropdownMenuItem>
            )}
            {canCover && !checking && !showCoverage && (
              <DropdownMenuItem onSelect={() => onOpenCoverage(doc.id)}>
                <ListChecks className="mr-2 size-4" />
                Test coverage
              </DropdownMenuItem>
            )}
            {canCheck && !showImpact && (
              <DropdownMenuItem onSelect={() => onOpenImpact(doc.id)}>
                <GitCompare className="mr-2 size-4" />
                Check impact on test cases
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => void download(doc.id)}>
              <Download className="mr-2 size-4" />
              Download as Markdown
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setHistory(doc)}>
              <History className="mr-2 size-4" />
              Version history{doc.version > 1 && ` (${doc.version})`}
            </DropdownMenuItem>
            {canManage && !doc.iaManaged && (
              <DropdownMenuItem disabled={reading} onSelect={() => setNewVersionOf(doc)}>
                <FilePlus2 className="mr-2 size-4" />
                Upload new version
              </DropdownMenuItem>
            )}
            {canManage && (
              <DropdownMenuItem onSelect={() => setMoving(doc)}>
                <FolderInput className="mr-2 size-4" />
                Move to folder…
              </DropdownMenuItem>
            )}
            {canManage && !doc.iaManaged && (
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setDeleting(doc)}
              >
                <Trash2 className="mr-2 size-4" />
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
            }

  return (
    <div className="space-y-4">
      {docs.length > 0 && (
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2">
            <Input
              className="w-full sm:w-64"
              placeholder="Search title, file, author…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Select
              value={kindFilter}
              onValueChange={(value) => setKindFilter(value as RequirementDocKind | "all")}
            >
              <SelectTrigger className="w-40" aria-label="Filter by type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                {REQUIREMENT_DOC_KINDS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {KIND_LABELS[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={readFilter}
              onValueChange={(value) => setReadFilter(value as "all" | "read" | "unread")}
            >
              <SelectTrigger className="w-48" aria-label="Filter by use">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Used and not used</SelectItem>
                <SelectItem value="read">In requirements or the IA</SelectItem>
                <SelectItem value="unread">Not used yet</SelectItem>
              </SelectContent>
            </Select>
            <Select value={sort} onValueChange={setSort}>
              <SelectTrigger className="w-48" aria-label="Sort documents">
                <ArrowUpDown className="mr-2 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="flex-1 truncate text-left">
                  <SelectValue />
                </span>
              </SelectTrigger>
              <SelectContent>
                {Object.entries(DOC_SORTS).map(([value, { label }]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {canManage && (
            <div className="flex gap-2">
              <Button variant={canGenerate ? "outline" : "default"} onClick={() => setUploadOpen(true)}>
                <Upload className="mr-2 size-4" />
                Add document
              </Button>
              {canGenerate && (
                <Button
                  onClick={() => setGenerateOpen(true)}
                  disabled={drafting}
                  title="The AI reads the PRD and FRD into the IA; you review it on the IA page"
                >
                  {drafting ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
                  {drafting ? "Generating IA…" : hasIa ? "Regenerate IA" : "Generate IA"}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {iaProposalWaiting && (
        // A call to act, not a footnote: the whole strip opens the review.
        <button
          type="button"
          onClick={onOpenIa}
          className="group flex w-full items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-left transition-colors hover:border-primary/50 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Workflow className="size-4" aria-hidden />
            {/* Something is waiting: a soft pulse on the icon. */}
            <span className="absolute -right-0.5 -top-0.5 flex size-2.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/60" />
              <span className="relative inline-flex size-2.5 rounded-full bg-primary" />
            </span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">
              The IA has{" "}
              <span className="rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold tabular-nums text-primary-foreground">
                {iaChangesWaiting}
              </span>{" "}
              change{iaChangesWaiting === 1 ? "" : "s"} waiting for review
            </span>
            <span className="block text-xs text-muted-foreground">
              Nothing changes until it is applied. Check each change, untick what to leave out, then Apply.
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground shadow-sm transition-colors group-hover:bg-primary/90">
            Review changes
            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </span>
        </button>
      )}

      {outdatedSources.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <p className="min-w-0 flex-1 space-y-1">
            <IaOutdatedText sources={outdatedSources} goBackTo={iaGoBackTo} />
          </p>
          {canManage && iaGoBackTo !== null && !iaProposalWaiting && (
            <IaGoBackButton projectId={projectId} goBackTo={iaGoBackTo} disabled={drafting} onProposed={onOpenIa} />
          )}
          {canManage && outdatedSources.some((source) => !source.undone) && (
            <Button size="sm" variant="link" className="h-auto p-0" disabled={drafting} onClick={() => setGenerateOpen(true)}>
              Regenerate IA
            </Button>
          )}
        </div>
      )}

      {docs.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No documents yet"
          description={
            canManage
              ? "Step 1: add the PRD and FRD — PDF, Word or Markdown — then Generate IA: the AI reads them into the IA, whose items are the requirements. A Swagger / OpenAPI spec or Postman collection is read straight into requirements, one per endpoint."
              : "QA has not added any requirement documents to this project yet."
          }
          action={
            canManage ? (
              <Button onClick={() => setUploadOpen(true)}>
                <Upload className="mr-2 size-4" />
                Add document
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <CardContent className={cn("divide-y overflow-y-auto p-0", SCROLL_BOX)}>
            {visible.length === 0 && (
              <p className="py-10 text-center text-sm text-muted-foreground">
                No documents match these filters.
              </p>
            )}
            {grouped
              ? groups.map((group) => {
                  const open = searching || !collapsed.has(group.folder);
                  return (
                    <div key={group.folder || "-"}>
                      <div className="flex items-center bg-muted/40 pr-2 hover:bg-muted/60">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2 px-4 py-2 text-left text-sm"
                        aria-expanded={open}
                        onClick={() =>
                          setCollapsed((current) => {
                            const next = new Set(current);
                            if (open) next.add(group.folder);
                            else next.delete(group.folder);
                            return next;
                          })
                        }
                      >
                        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                        <Folder className="size-4 text-muted-foreground" aria-hidden />
                        <span className={cn("font-medium", !group.folder && "text-muted-foreground")}>
                          {group.folder || "No folder"}
                        </span>
                        <span className="ml-auto text-xs text-muted-foreground">
                          {group.count} document{group.count === 1 ? "" : "s"} · updated{" "}
                          {formatRelative(group.updatedAt)}
                        </span>
                      </button>
                      {canManage && group.folder && (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-7 shrink-0 text-muted-foreground"
                          aria-label={`Rename folder ${group.folder}`}
                          title="Rename folder"
                          onClick={() => setRenaming(group.folder)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                      )}
                      </div>
                      {open && <div className="divide-y border-t">{group.items.map(renderDoc)}</div>}
                    </div>
                  );
                })
              : paging.pageItems.map(renderDoc)}
          </CardContent>
        </Card>
      )}

      {visible.length > 0 && (
        <PaginationControls
          page={paging.page}
          pageSize={paging.pageSize}
          total={paging.total}
          totalPages={paging.totalPages}
          onPageChange={paging.setPage}
          onPageSizeChange={paging.setPageSize}
        />
      )}

      <UploadDialog
        projectId={projectId}
        projectVersion={projectVersion}
        folders={folders}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onIaImported={() => {
          router.refresh();
          onIaImported();
        }}
        onUploaded={afterUpload}
      />

      <UploadDialog
        projectId={projectId}
        projectVersion={projectVersion}
        folders={folders}
        newVersionOf={newVersionOf}
        open={newVersionOf !== null}
        onOpenChange={(open) => !open && setNewVersionOf(null)}
        onUploaded={afterUpload}
      />

      <DocumentTextDialog doc={viewing?.doc ?? null} version={viewing?.version} onClose={() => setViewing(null)} />

      <MoveToFolderDialog doc={moving} folders={folders} onClose={() => setMoving(null)} />
      <RenameFolderDialog
        projectId={projectId}
        folder={renaming}
        folders={folders}
        count={renaming ? (folderStats.get(renaming)?.count ?? 0) : 0}
        onClose={() => setRenaming(null)}
      />

      <StoryboardDialog projectId={projectId} docId={storyboardOf} onClose={() => setStoryboardOf(null)} />
      <VersionHistoryDialog
        doc={history}
        canManage={canManage}
        onClose={() => setHistory(null)}
        onOpenIa={onOpenIa}
        onView={(doc, version) => setViewing({ doc, version })}
      />

      <IaDraftDialog
        projectId={projectId}
        docs={docs}
        hasIa={hasIa}
        outdatedDocIds={outdatedSources.map((source) => source.docId)}
        open={generateOpen}
        onOpenChange={(open) => {
          setGenerateOpen(open);
          if (!open) onGenerateRequestHandled?.();
        }}
        startAi={startAi}
      />

      <ConfirmDialog
        open={dedupe !== null}
        onOpenChange={(open) => !open && setDedupe(null)}
        title={`Remove the requirements read from "${dedupe?.title ?? ""}"?`}
        description="The IA was generated from this document, so its items cover the same features: these requirements list them a second time. They are marked removed. Test cases drafted from them stay, still linked, and are not flagged; they do not count towards the IA's coverage."
        confirmLabel="Remove"
        onConfirm={removeDuplicates}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete "${deleting?.title ?? ""}"?`}
        description={
          deleting && deleting.requirementCount > 0
            ? `Its ${deleting.requirementCount} requirements are deleted with it, and their links to test cases are removed. The test cases themselves stay.`
            : "The document is removed from this project."
        }
        onConfirm={handleDelete}
      />
    </div>
  );
}

/**
 * Add a document, or — with `newVersionOf` — replace an existing one's text
 * with a newer version, whose reading is then compared with the one before.
 */
/** A numbered step of the upload form. */
function StepHeading({
  n,
  title,
  optional,
  last,
  children,
}: {
  n: number;
  title: string;
  optional?: boolean;
  last?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      {!(n === 1 && last) && (
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
          {n}
        </span>
      )}
      <h3 className="text-sm font-medium">{title}</h3>
      {optional && <span className="text-xs text-muted-foreground">optional</span>}
      {children}
    </div>
  );
}

/** A document just added, or given a new version. */
type Uploaded = { id: string; kind: RequirementDocKind; devRequest: boolean };

function UploadDialog({
  projectId,
  projectVersion,
  folders,
  newVersionOf,
  open,
  onOpenChange,
  onUploaded,
  onIaImported,
}: {
  projectId: string;
  projectVersion: string | null;
  /** The project's folders, to pick one. */
  folders: string[];
  newVersionOf?: RequirementDocDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What was added (several at once from a multi-file pick), to read or point to the IA. */
  onUploaded: (uploaded: Uploaded[]) => void;
  /** The file was an IA template: imported on the IA page as a proposal, not added as a document. */
  onIaImported?: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"file" | "paste">("file");
  /** The files picked; several only for new documents. */
  const [files, setFiles] = useState<File[]>([]);
  const file = files.length === 1 ? files[0]! : null;
  const multi = files.length > 1;
  /** Each file's type when several are added; detected when absent. */
  const [kinds, setKinds] = useState<Record<string, RequirementDocKind | "AUTO">>({});
  /** Among several, the ones that are filled-in IA templates: those are imported on their own. */
  const [iaSheetsAmong, setIaSheetsAmong] = useState<string[]>([]);
  /** The latest single pick, so a slow sheet check does not land on a newer one. */
  const pickRef = useRef<File | null>(null);
  /** The chosen IA sheet's Target Version, read as soon as it is picked. */
  const [sheetVersion, setSheetVersion] = useState<string | null>(null);
  /** The chosen file is a filled-in IA template, which goes to the IA page. */
  const [isIaSheet, setIsIaSheet] = useState(false);
  const [updateVersion, setUpdateVersion] = useState(false);
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  // Detected from the document unless chosen: a PRD is background, an FRD
  // or other spec is read into requirements.
  const [kind, setKind] = useState<RequirementDocKind | "AUTO">("AUTO");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);

  function reset() {
    setFiles([]);
    setKinds({});
    setIaSheetsAmong([]);
    pickRef.current = null;
    setSheetVersion(null);
    setIsIaSheet(false);
    setUpdateVersion(false);
    setTitle("");
    setFolder("");
    setContent("");
    setKind("AUTO");
    if (fileRef.current) fileRef.current.value = "";
  }

  /**
   * Whether a spreadsheet is the IA template, and its Target Version, to
   * compare with the project's before importing it.
   */
  async function readSheet(picked: File) {
    try {
      const [XLSX, { readIaSheet }] = await Promise.all([import("xlsx"), import("@/utils/ia-workbook")]);
      const book = XLSX.read(await picked.arrayBuffer());
      // A newer pick may have replaced it meanwhile.
      if (pickRef.current !== picked) return;
      setSheetVersion(iaTargetVersion(book));
      setIsIaSheet(!newVersionOf && readIaSheet(book) !== null);
    } catch {
      // Not readable here: the upload reads it as usual, without the version check.
    }
  }

  /** The IA templates among several picked files: they cannot go up with the rest. */
  async function findIaSheets(list: File[]) {
    const sheets = list.filter((picked) => /\.xlsx$/i.test(picked.name));
    if (!sheets.length) return setIaSheetsAmong([]);
    try {
      const [XLSX, { readIaSheet }] = await Promise.all([import("xlsx"), import("@/utils/ia-workbook")]);
      const found: string[] = [];
      for (const sheet of sheets) {
        if (readIaSheet(XLSX.read(await sheet.arrayBuffer())) !== null) found.push(sheet.name);
      }
      setIaSheetsAmong(found);
    } catch {
      setIaSheetsAmong([]);
    }
  }

  /** Picked or dropped: added to the list (replacing the file, for a new version). */
  function pick(picked: File[]) {
    if (!picked.length) return;
    const next = newVersionOf
      ? picked.slice(0, 1)
      : [...files, ...picked.filter((one) => !files.some((had) => had.name === one.name))];
    setFiles(next);
    setSheetVersion(null);
    setIsIaSheet(false);
    setUpdateVersion(false);
    if (fileRef.current) fileRef.current.value = "";
    if (next.length === 1) {
      pickRef.current = next[0]!;
      setIaSheetsAmong([]);
      if (/\.xlsx$/i.test(next[0]!.name)) void readSheet(next[0]!);
    } else {
      pickRef.current = null;
      void findIaSheets(next);
    }
  }

  /** Taken off the list; the checks run again on what is left. */
  function unpick(gone: File) {
    const next = files.filter((one) => one !== gone);
    setFiles(next);
    setSheetVersion(null);
    setIsIaSheet(false);
    setUpdateVersion(false);
    if (next.length === 1) {
      pickRef.current = next[0]!;
      setIaSheetsAmong([]);
      if (/\.xlsx$/i.test(next[0]!.name)) void readSheet(next[0]!);
    } else {
      pickRef.current = null;
      void findIaSheets(next);
    }
  }

  /** Several files: each added in turn; one that fails stays listed, the ones before it are kept. */
  async function saveMany() {
    const url = `/api/projects/${projectId}/requirement-docs`;
    const added: Uploaded[] = [];
    try {
      for (const one of files) {
        const chosen = fixedKind(one.name) ? "OTHER" : kinds[one.name];
        const form = new FormData();
        form.append("file", one);
        form.append("title", "");
        if (chosen && chosen !== "AUTO") form.append("kind", chosen);
        form.append("folder", folder);
        try {
          const created = await api.post<{ id: string; kind?: RequirementDocKind; devRequest?: boolean }>(url, form);
          added.push({
            id: created.id,
            kind: created.kind ?? (chosen && chosen !== "AUTO" ? chosen : "OTHER"),
            devRequest: created.devRequest ?? false,
          });
          setFiles((current) => current.filter((other) => other !== one));
        } catch (error) {
          throw new Error(`${one.name}: ${errorMessage(error)}`);
        }
      }
      const count = (k: RequirementDocKind) => added.filter((doc) => doc.kind === k).length;
      toast.success(`Added ${added.length} documents`, {
        description: (["PRD", "FRD", "OTHER"] as const)
          .filter((k) => count(k))
          .map((k) => `${count(k)} ${KIND_LABELS[k]}${count(k) === 1 ? "" : "s"}`)
          .join(", "),
      });
      reset();
      onOpenChange(false);
    } finally {
      if (added.length) onUploaded(added);
    }
  }

  /** Asked in the dialog, never done unasked: the version is on client documents. */
  async function updateProjectVersion() {
    if (!updateVersion || !versionDiffers(sheetVersion, projectVersion)) return;
    await api
      .patch(`/api/projects/${projectId}/version`, { version: sheetVersion })
      .then(() => toast.success(`Project version is now ${sheetVersion}`))
      .catch((error) => toast.error(`Added, but the version was not updated: ${errorMessage(error)}`));
  }

  async function handleSave() {
    setSaving(true);
    try {
      if (mode === "file" && multi) {
        await saveMany();
        return;
      }
      const url = newVersionOf
        ? `/api/requirement-docs/${newVersionOf.id}/versions`
        : `/api/projects/${projectId}/requirement-docs`;
      let created: {
        id: string;
        kind?: RequirementDocKind;
        devRequest?: boolean;
      };
      const chosen = fixed ? "OTHER" : kind === "AUTO" ? undefined : kind;
      if (mode === "file") {
        if (!file) throw new Error("Choose a file to upload");
        if (isIaSheet && onIaImported) {
          const form = new FormData();
          form.append("file", file);
          await api.post(`/api/projects/${projectId}/ia/import`, form);
          toast.success("Imported into the IA as a proposal", {
            description: "Review what it changes there, then apply it.",
          });
          await updateProjectVersion();
          reset();
          onOpenChange(false);
          onIaImported();
          return;
        }
        const form = new FormData();
        form.append("file", file);
        form.append("title", title);
        if (chosen) form.append("kind", chosen);
        form.append("folder", folder);
        created = await api.post(url, form);
      } else {
        created = await api.post(url, newVersionOf ? { content } : { title, kind: chosen, folder, content });
      }
      const savedKind = newVersionOf?.kind ?? created.kind ?? chosen ?? "OTHER";
      toast.success(newVersionOf ? "New version uploaded" : `Added as ${KIND_LABELS[savedKind]}`, {
        description:
          savedKind === "PRD" ? "The AI uses it as product background whenever it drafts test cases." : undefined,
      });
      await updateProjectVersion();
      reset();
      onOpenChange(false);
      onUploaded([{ id: created.id, kind: savedKind, devRequest: created.devRequest ?? false }]);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  // What happens to it, as far as can be told before its text is read.
  const fixed = mode === "file" && file ? fixedKind(file.name) : null;
  const named = kindNamedIn({ title, fileName: mode === "file" ? file?.name : null });
  const devRequest = mode === "file" && isDevRequestName(file?.name);
  const effective = kind === "AUTO" ? named : kind;
  const auto = kind === "AUTO";
  const kindHint =
    devRequest && effective !== "PRD"
      ? "A development request from WE-ADP Builder: it goes up as an FRD for one change, and is checked against the test cases it may outdate."
      : effective === "PRD"
      ? `${auto ? "Looks like a PRD. " : ""}Background for the IA: no requirements are listed from it.`
      : effective === "FRD"
        ? `${auto ? "Looks like an FRD. " : ""}The IA is generated from it straight away, for you to review before it is applied.`
        : "A PRD is background for the IA; an FRD generates the IA. We look for PRD or FRD in the name and first page — if neither is there, it is read straight into requirements without the IA, so choose one to be sure.";

  const ready =
    mode === "file"
      ? files.length > 0 && iaSheetsAmong.length === 0
      : (newVersionOf || title.trim().length >= 2) && content.trim().length >= 50;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {newVersionOf
              ? `New version of "${newVersionOf.title}"`
              : "Add a requirements document"}
          </DialogTitle>
          <DialogDescription>
            {newVersionOf
              ? newVersionOf.kind === "PRD"
                ? `Replaces version ${newVersionOf.version}, which is kept. Drafting uses the new text as product background from now on.`
                : `Replaces version ${newVersionOf.version}, which is kept. The AI reads the new text on your Claude subscription and marks each requirement new, changed or not found, so you can review the test cases linked to them.`
              : "Add one file or several — the PRD and the FRD together, say — then check their type."}
          </DialogDescription>
        </DialogHeader>

        <Tabs value={mode} onValueChange={(value) => setMode(value as "file" | "paste")} className="space-y-5">
          <section className="space-y-3">
            <StepHeading n={1} title={newVersionOf ? "Add the new version" : "Add the document"} last={!!newVersionOf}>
              <TabsList className="ml-auto h-8">
                <TabsTrigger value="file" className="h-6 text-xs">Upload a file</TabsTrigger>
                <TabsTrigger value="paste" className="h-6 text-xs">Paste text</TabsTrigger>
              </TabsList>
            </StepHeading>

            <TabsContent value="file" className="mt-0 space-y-2">
              <input
                ref={fileRef}
                type="file"
                accept={ACCEPT}
                multiple={!newVersionOf}
                className="sr-only"
                onChange={(event) => pick([...(event.target.files ?? [])])}
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => fileRef.current?.click()}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  pick([...event.dataTransfer.files]);
                }}
                className={cn(
                  "flex w-full flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-sm text-muted-foreground transition-colors hover:bg-muted/50",
                  file && "border-solid border-status-passed/40 bg-status-passed/5",
                  multi && "py-4",
                )}
              >
                {file ? (
                  <>
                    <FileText className="size-5 text-status-passed" />
                    <span className="font-medium text-foreground">{file.name}</span>
                    <span className="text-xs">
                      {newVersionOf ? "Click to choose another file" : "Click or drop to add more files, e.g. the PRD and the FRD"}
                    </span>
                  </>
                ) : multi ? (
                  <>
                    <Upload className="size-5" />
                    <span className="font-medium text-foreground">{files.length} files</span>
                    <span className="text-xs">Click or drop to add more</span>
                  </>
                ) : (
                  <>
                    <Upload className="size-5" />
                    <span className="font-medium text-foreground">
                      {newVersionOf ? "Choose a file" : "Choose or drop files"}
                    </span>
                    <span className="text-xs">
                      {newVersionOf ? "" : "One or several, e.g. the PRD and the FRD. "}PRD and FRD as PDF, Word or Markdown,
                      the IA as Excel, API specs as Swagger / OpenAPI or Postman — up to 20 MB each
                    </span>
                  </>
                )}
              </button>
              {file && !newVersionOf && (
                <div className="flex justify-end">
                  <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={saving} onClick={() => unpick(file)}>
                    <X className="mr-1 size-3.5" />
                    Remove
                  </Button>
                </div>
              )}
              {multi && (
                <ul className="space-y-1.5">
                  {files.map((one) => {
                    const guess = kindNamedIn({ fileName: one.name });
                    const fixedOne = fixedKind(one.name);
                    return (
                      <li key={one.name} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
                        <FileText className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate" title={one.name}>
                          {one.name}
                        </span>
                        {iaSheetsAmong.includes(one.name) ? (
                          <span className="shrink-0 text-xs text-status-blocked">IA template: add it on its own</span>
                        ) : fixedOne ? (
                          <span className="shrink-0 text-xs text-muted-foreground" title={fixedOne.hint}>
                            {fixedOne.label}
                          </span>
                        ) : (
                          <Select
                            value={kinds[one.name] ?? "AUTO"}
                            onValueChange={(value) =>
                              setKinds((current) => ({ ...current, [one.name]: value as RequirementDocKind | "AUTO" }))
                            }
                          >
                            <SelectTrigger className="h-7 w-36 text-xs" aria-label={`Type of ${one.name}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="AUTO">Detect{guess ? ` (${KIND_LABELS[guess]})` : ""}</SelectItem>
                              {CHOOSABLE_KINDS.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {KIND_LABELS[option]}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-7"
                          disabled={saving}
                          aria-label={`Remove ${one.name}`}
                          onClick={() => unpick(one)}
                        >
                          <X className="size-4" />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {iaSheetsAmong.length > 0 && (
                <p className="text-xs text-status-blocked">
                  A filled-in IA template is imported into the IA, not added as a document: remove it here and add it
                  on its own.
                </p>
              )}
              {file && fileHint(file.name) && <p className="text-xs text-muted-foreground">{fileHint(file.name)}</p>}
              {isIaSheet && (
                <p className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
                  This is a filled-in IA template. It is imported into the <span className="font-medium">IA</span> (Requirements › IA) as
                  a proposal to review, not added as a document.
                </p>
              )}
              {mode === "file" && versionDiffers(sheetVersion, projectVersion) && (
                <label className="flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                  <Checkbox
                    className="mt-0.5"
                    checked={updateVersion}
                    onCheckedChange={(checked) => setUpdateVersion(checked === true)}
                  />
                  <span>
                    <span className="font-medium">
                      This sheet is for version {sheetVersion}
                      {projectVersion ? `; the project is on ${projectVersion}.` : "; the project has no version yet."}
                    </span>{" "}
                    Also update the project to {sheetVersion}. Reports and client documents show the project&apos;s
                    version.
                  </span>
                </label>
              )}
              {!newVersionOf && files.length === 0 && (
                <div className="space-y-2.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">Not sure what to upload?</p>
                  <div className="flex items-start gap-2">
                    <FileSpreadsheet className="mt-px size-4 shrink-0" />
                    <p>
                      <span className="text-foreground">Making the IA:</span> add the PRD and FRD here — both at
                      once is fine. The IA is generated from them straight away, for you to review. A filled-in IA template added here is imported into it.
                    </p>
                  </div>
                  <div className="flex items-start gap-2">
                    <Braces className="mt-px size-4 shrink-0" />
                    <p>
                      <span className="text-foreground">Testing an API:</span> upload its Swagger / OpenAPI file or
                      Postman collection. Each endpoint becomes a requirement.
                    </p>
                  </div>
                </div>
              )}
            </TabsContent>

            <TabsContent value="paste" className="mt-0">
              <Textarea
                rows={10}
                value={content}
                placeholder="Paste the document here. Headings help the AI keep sections apart."
                onChange={(event) => setContent(event.target.value)}
              />
            </TabsContent>
          </section>

          {!newVersionOf && !isIaSheet && !multi && (
            <section className="space-y-3">
              <StepHeading n={2} title="Check its type" />
              {fixed ? (
                <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  <span className="font-medium">{fixed.label}.</span>{" "}
                  <span className="text-muted-foreground">{fixed.hint}</span>
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 sm:items-center">
                  <Select value={kind} onValueChange={(value) => setKind(value as RequirementDocKind | "AUTO")}>
                    <SelectTrigger id="doc-kind" aria-label="Type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="AUTO">Detect automatically</SelectItem>
                      {CHOOSABLE_KINDS.map((option) => (
                        <SelectItem key={option} value={option}>
                          {KIND_LABELS[option]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs leading-snug text-muted-foreground">{kindHint}</p>
                </div>
              )}
            </section>
          )}

          {!newVersionOf && !isIaSheet && (
            <section className="space-y-3">
              <StepHeading n={multi ? 2 : 3} title={multi ? "Put them in a folder" : "Name it"} optional last />
              <div className="grid gap-3 sm:grid-cols-2">
                <div className={cn("space-y-1.5", multi && "hidden")}>
                  <div className="flex h-4 items-center">
                    <Label htmlFor="doc-title" className="text-xs text-muted-foreground">Title</Label>
                  </div>
                  <Input
                    id="doc-title"
                    value={title}
                    placeholder={mode === "file" ? "Defaults to the file name" : "e.g. Payment FRD v1.2"}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex h-4 items-center gap-1">
                    <Label htmlFor="doc-folder" className="text-xs text-muted-foreground">Folder</Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
                          aria-label={FOLDER_HELP}
                        >
                          <Info className="size-3" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-64">{FOLDER_HELP}</TooltipContent>
                    </Tooltip>
                  </div>
                  <FolderField id="doc-folder" value={folder} onChange={setFolder} folders={folders} />
                </div>
              </div>
            </section>
          )}
        </Tabs>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!ready || saving} onClick={() => void handleSave()}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            {newVersionOf
              ? "Upload and compare"
              : isIaSheet
                ? "Import into the IA"
                : multi
                  ? `Add ${files.length} documents`
                  : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The document's text as a Markdown file; the original upload is not kept. */
async function download(docId: string, version?: number) {
  try {
    await downloadFile(`/api/requirement-docs/${docId}/download${version ? `?version=${version}` : ""}`);
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

function DocumentTextDialog({
  doc,
  version,
  onClose,
}: {
  doc: RequirementDocDto | null;
  /** An earlier version; the current one when absent. */
  version?: number;
  onClose: () => void;
}) {
  const [content, setContent] = useState<string | null>(null);
  const docId = doc?.id;
  const query = version ? `?version=${version}` : "";

  useEffect(() => {
    if (!docId) return;
    let cancelled = false;
    setContent(null);
    api
      .get<{ content: string }>(`/api/requirement-docs/${docId}${query}`)
      .then((result) => {
        if (!cancelled) setContent(result.content);
      })
      .catch((error) => toast.error(errorMessage(error)));
    return () => {
      cancelled = true;
    };
  }, [docId, query]);

  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {doc?.title}
            {version && version !== doc?.version && ` — version ${version}`}
          </DialogTitle>
          <DialogDescription>The text the AI reads — as extracted from {doc?.fileName ?? "the pasted text"}.</DialogDescription>
        </DialogHeader>
        {doc && (
          <div className="flex justify-end">
            <Button size="sm" variant="outline" onClick={() => void download(doc.id, version)}>
              <Download className="mr-2 size-4" />
              Download
            </Button>
          </div>
        )}
        {content === null ? (
          <div className="flex justify-center py-10">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-relaxed">
            {content}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A folder name: one of the project's, or a new one typed in.
 *
 * Its own list rather than a <datalist>: browsers draw a datalist's popup
 * detached from the field inside a dialog (it floated over the Title field).
 */
function FolderField({
  id,
  value,
  onChange,
  folders,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  folders: string[];
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const term = value.trim().toLowerCase();
  const matches = folders.filter((folder) => !term || folder.toLowerCase().includes(term));
  const isNew = term !== "" && !folders.some((folder) => folder.toLowerCase() === term);
  const showList = open && (matches.length > 0 || isNew);

  function pick(folder: string) {
    onChange(folder);
    setOpen(false);
    setActive(-1);
  }

  return (
    <div className="relative">
      <Input
        id={id}
        value={value}
        maxLength={80}
        autoComplete="off"
        role="combobox"
        aria-expanded={showList}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        className={cn(folders.length > 0 && "pr-9")}
        placeholder={folders.length ? "Pick a feature or type a new one" : "e.g. Billing — leave empty for none"}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(event) => {
          if (!showList) {
            if (event.key === "ArrowDown") setOpen(true);
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive((current) =>
              event.key === "ArrowDown" ? Math.min(current + 1, matches.length - 1) : Math.max(current - 1, -1),
            );
          } else if (event.key === "Enter" && active >= 0 && active < matches.length) {
            // Picks the highlighted folder instead of submitting the form.
            event.preventDefault();
            pick(matches[active]!);
          }
        }}
      />
      {folders.length > 0 && (
        <ChevronDown
          className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
      )}
      {showList && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute z-50 mt-1 max-h-52 w-full overflow-y-auto rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md"
        >
          {matches.map((folder, index) => (
            <li
              key={folder}
              role="option"
              aria-selected={folder === value.trim()}
              // mousedown, not click: the field's blur would close the list first.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(folder);
              }}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5",
                index === active && "bg-accent text-accent-foreground",
              )}
            >
              <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{folder}</span>
              {folder === value.trim() && <Check className="ml-auto size-4 shrink-0" aria-hidden />}
            </li>
          ))}
          {isNew && (
            <li
              role="option"
              aria-selected={false}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(value.trim());
              }}
              className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-muted-foreground hover:bg-accent"
            >
              <Plus className="size-4 shrink-0" aria-hidden />
              New folder “{value.trim()}”
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Put a document in another feature folder, or in none. */
function MoveToFolderDialog({
  doc,
  folders,
  onClose,
}: {
  doc: RequirementDocDto | null;
  folders: string[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [shownFor, setShownFor] = useState<string | null>(null);
  if ((doc?.id ?? null) !== shownFor) {
    setShownFor(doc?.id ?? null);
    setFolder(doc?.folder ?? "");
  }

  async function save() {
    if (!doc) return;
    setSaving(true);
    try {
      await api.patch(`/api/requirement-docs/${doc.id}`, { folder: folder.trim() || null });
      toast.success(folder.trim() ? `Moved to ${folder.trim()}` : "Taken out of its folder");
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move “{doc?.title}”</DialogTitle>
          <DialogDescription>
            Keep a feature’s documents together. Leave it empty to take the document out of any folder.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <FolderField id="move-folder" value={folder} onChange={setFolder} folders={folders} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || folder.trim() === (doc?.folder ?? "")}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
              Move
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Rename a feature folder. Every document in it moves, so its requirements
 * follow under Requirements. Another folder's name joins the two.
 */
function RenameFolderDialog({
  projectId,
  folder,
  folders,
  count,
  onClose,
}: {
  projectId: string;
  folder: string | null;
  folders: string[];
  count: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [shownFor, setShownFor] = useState<string | null>(null);
  if (folder !== shownFor) {
    setShownFor(folder);
    setName(folder ?? "");
  }
  const next = name.trim();
  const joins = next !== folder ? folders.find((other) => other === next) : undefined;

  async function save() {
    if (!folder || !next) return;
    setSaving(true);
    try {
      await api.patch(`/api/projects/${projectId}/requirement-docs/folders`, { from: folder, to: next });
      toast.success(joins ? `Moved ${folder} into ${next}` : `Renamed to ${next}`);
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={folder !== null} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename folder “{folder}”</DialogTitle>
          <DialogDescription>
            Its {count} document{count === 1 ? "" : "s"} move{count === 1 ? "s" : ""} to the new name, and their
            requirements follow under Requirements.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="rename-folder">Folder name</Label>
            <Input
              id="rename-folder"
              value={name}
              maxLength={80}
              autoComplete="off"
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
            {joins && (
              <p className="text-xs text-status-blocked">
                “{joins}” already exists — the two folders will become one.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !next || next === folder}>
              {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
              {joins ? "Merge folders" : "Rename"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What undoing the version means for the IA, which keeps its own versions. */
function IaUndoNote({ effect }: { effect: IaUndoEffectDto }) {
  const draft =
    effect.waiting === "SAME" ? "The IA proposal waiting for review was drafted from this version: discard it." : null;
  if (!effect.usesIt) return draft && <p>{draft}</p>;
  const byHand = "so it stays as it is: remove the items that no longer apply on the IA page.";
  return (
    <>
      <p>
        <span className="font-medium text-foreground">The IA was generated from this version too.</span>{" "}
        {effect.goBackTo !== null
          ? effect.waiting
            ? `An IA proposal is waiting: apply or discard it, then choose Go back to IA v${effect.goBackTo} on the IA page.`
            : `Going back to IA v${effect.goBackTo} will be proposed. The IA and its requirements change only when you apply it.`
          : effect.reason === "EDITED"
            ? `It has been edited since, ${byHand}`
            : effect.reason === "OTHER_DOCS"
              ? `Other documents went into it at the same time, ${byHand}`
              : `There is no IA before it to go back to, ${byHand}`}
      </p>
      {draft && <p>{draft}</p>}
    </>
  );
}

/** Every version of a document, newest first, to view or download. */
function VersionHistoryDialog({
  doc,
  canManage,
  onClose,
  onOpenIa,
  onView,
}: {
  doc: RequirementDocDto | null;
  canManage: boolean;
  onClose: () => void;
  onOpenIa: () => void;
  onView: (doc: RequirementDocDto, version: number) => void;
}) {
  const router = useRouter();
  const [versions, setVersions] = useState<RequirementDocVersionDto[] | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [iaEffect, setIaEffect] = useState<IaUndoEffectDto | null>(null);
  const [checking, setChecking] = useState(false);
  const docId = doc?.id;

  /** Asked as the dialog opens: the IA may have changed since the page loaded. */
  async function confirmUndo() {
    if (!docId) return;
    setChecking(true);
    try {
      setIaEffect(await api.get<IaUndoEffectDto>(`/api/requirement-docs/${docId}/versions/latest`));
      setUndoing(true);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setChecking(false);
    }
  }

  async function undoLatest() {
    if (!docId) return;
    try {
      const { version, iaGoesBackTo } = await api.delete<{ version: number; iaGoesBackTo: number | null }>(
        `/api/requirement-docs/${docId}/versions/latest`,
      );
      toast.success(
        `Back to version ${version}`,
        iaGoesBackTo === null
          ? undefined
          : {
              description: `Going back to IA v${iaGoesBackTo} is proposed. Review it, then apply it.`,
              action: { label: "Open IA", onClick: onOpenIa },
            },
      );
      router.refresh();
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  }

  useEffect(() => {
    if (!docId) return;
    let cancelled = false;
    setVersions(null);
    api
      .get<RequirementDocVersionDto[]>(`/api/requirement-docs/${docId}/versions`)
      .then((result) => {
        if (!cancelled) setVersions(result);
      })
      .catch((error) => toast.error(errorMessage(error)));
    return () => {
      cancelled = true;
    };
  }, [docId]);

  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Versions of “{doc?.title}”</DialogTitle>
          <DialogDescription>
            Every uploaded version is kept. Requirements follow the current one; after a new version,
            the requirement list shows which were added, changed or not found.
          </DialogDescription>
        </DialogHeader>
        {versions === null ? (
          <div className="flex justify-center py-8">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <ul className="divide-y rounded-md border">
            {versions.map((v) => (
              <li key={v.version} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    Version {v.version}
                    {v.current && (
                      <Badge variant="secondary" className="ml-2 font-normal">
                        Current
                      </Badge>
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {v.uploadedBy?.name ?? "Someone"} · {formatRelative(v.uploadedAt)} ·{" "}
                    {v.fileName ?? "Pasted text"} · {Math.max(1, Math.round(v.charCount / 1000))}k characters
                  </p>
                </div>
                {canManage && v.current && v.version > 1 && !doc?.iaManaged && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Undo version ${v.version}`}
                    title={`Undo version ${v.version}`}
                    disabled={checking}
                    onClick={() => void confirmUndo()}
                  >
                    <Undo2 className="size-4" />
                  </Button>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`View version ${v.version}`}
                  onClick={() => doc && onView(doc, v.version)}
                >
                  <Eye className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Download version ${v.version}`}
                  onClick={() => doc && void download(doc.id, v.version)}
                >
                  <Download className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
      <ConfirmDialog
        open={undoing}
        onOpenChange={setUndoing}
        title={`Undo version ${doc?.version ?? ""}?`}
        description={
          <div className="space-y-2">
            <p>
              {`The document goes back to version ${(doc?.version ?? 2) - 1}. Requirements this version added are deleted (their test cases stay, unlinked); ones it changed get their earlier text back and need the PO to verify them again.`}
            </p>
            {iaEffect && <IaUndoNote effect={iaEffect} />}
          </div>
        }
        confirmLabel="Undo version"
        onConfirm={undoLatest}
      />
    </Dialog>
  );
}
