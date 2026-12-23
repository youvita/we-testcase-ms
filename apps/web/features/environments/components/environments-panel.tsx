"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRightLeft,
  ChevronDown,
  Copy,
  Download,
  Globe,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Server,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import {
  runEnvironmentSchema,
  type Platform,
  type RunEnvironmentDto,
  type RunEnvironmentFile,
  type RunEnvironmentFileOutput,
  type RunEnvironmentImportResult,
  type RunEnvironmentOutput,
  type RunVariableGroup,
} from "@wetestcase/dto";
import { cn } from "@/lib/utils";
import { SecretsPasswordDialog } from "./secrets-password-dialog";
import { api, errorMessage, saveBlob } from "@/utils/api-client";
import type { SuggestedVariable } from "@/utils/case-variables";
import { environmentsFile, environmentsFileName, readEnvironmentsFile } from "@/utils/environment-file";
import { missingVariables } from "@/utils/environment-variables";
import { readPostmanEnvironment, skippedSummary } from "@/utils/postman-environment";

/**
 * Where runs point. Each environment has a base URL per platform and named
 * variables scripts read as `vars.NAME`; secret ones are write-only here.
 *
 * One is the project's default — listed first and preselected wherever an
 * environment is chosen. The first one added becomes it.
 */
export function EnvironmentsPanel({
  projectId,
  projectName,
  environments,
  canManage,
  platforms,
}: {
  projectId: string;
  projectName: string;
  environments: RunEnvironmentDto[];
  canManage: boolean;
  platforms?: Platform[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<RunEnvironmentDto | "new" | null>(null);
  const [deleting, setDeleting] = useState<RunEnvironmentDto | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  /** The file being exported or imported whose secrets need a password. */
  const [passwordFor, setPasswordFor] = useState<"export" | RunEnvironmentFileOutput | null>(null);
  const secretCount = environments.reduce((n, env) => n + env.variables.filter((v) => v.secret && !v.empty).length, 0);

  /** Every environment as one file; with a password, the server adds the secret values encrypted. */
  async function exportAll(password?: string) {
    const file = password
      ? await api.post<RunEnvironmentFile>(`/api/projects/${projectId}/run-environments/export`, { password })
      : environmentsFile(environments);
    saveBlob(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }), environmentsFileName(projectName));
    const count = `Exported ${file.environments.length} environment${file.environments.length === 1 ? "" : "s"}`;
    if (!password && secretCount > 0) {
      toast.warning(count, {
        description: "Secret values are not in the file: they must be typed in again after an import.",
        duration: 12_000,
      });
    } else {
      toast.success(count, {
        description: password
          ? "Keep the password: the secrets cannot be read without it. Other values are plain text."
          : "The file holds the variable values as plain text. Keep it private.",
      });
    }
  }

  async function chooseFile(chosen: File) {
    try {
      const file = readEnvironmentsFile(await chosen.text());
      if (file.secrets) {
        setPasswordFor(file);
        return;
      }
      setImporting(true);
      await importFile(file);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setImporting(false);
    }
  }

  async function importFile(file: RunEnvironmentFileOutput, password?: string) {
    const result = await api.post<RunEnvironmentImportResult>(
      `/api/projects/${projectId}/run-environments/import`,
      { ...file, password },
    );
    const skipped = result.skipped.length ? `Skipped ${result.skipped.join(", ")}: already in this project.` : "";
    const blank = result.blankSecrets.length
      ? `Fill in the secrets: ${result.blankSecrets.map((s) => `${s.key} (${s.environment})`).join(", ")}.`
      : "";
    const description = [skipped, blank].filter(Boolean).join(" ") || undefined;
    if (result.added.length === 0) toast.warning("Nothing imported", { description });
    else toast.success(`Imported ${result.added.join(", ")}`, { description, duration: description ? 12_000 : undefined });
    router.refresh();
  }

  const importButton = (
    <Button variant="outline" disabled={importing} onClick={() => fileInput.current?.click()}>
      {importing ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Upload className="mr-2 size-4" />}
      Import
    </Button>
  );

  async function makeDefault(env: RunEnvironmentDto) {
    try {
      await api.post(`/api/run-environments/${env.id}/default`);
      toast.success(`${env.name} is now the default environment`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  /** Copy it, then open the copy: it needs a new name and usually a new URL. */
  async function duplicate(env: RunEnvironmentDto) {
    try {
      const copy = await api.post<RunEnvironmentDto>(`/api/run-environments/${env.id}/duplicate`);
      toast.success(`Created ${copy.name}`, {
        description: "Rename it and change its URLs and accounts.",
      });
      router.refresh();
      setEditing(copy);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await api.delete(`/api/run-environments/${deleting.id}`);
      toast.success(`Deleted ${deleting.name}`);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  }

  return (
    <div className="space-y-4">
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label="Environments file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void chooseFile(file);
        }}
      />
      {environments.length === 0 ? (
        <EmptyState
          icon={Server}
          title="No environments yet"
          description="Add the environment your scripts run against — for example SIT with its web and API base URLs and a test account."
          action={
            canManage ? (
              <div className="flex flex-wrap justify-center gap-2">
                {importButton}
                <Button onClick={() => setEditing("new")} data-tour="env-add">
                  <Plus className="mr-2 size-4" />
                  Add environment
                </Button>
              </div>
            ) : undefined
          }
        />
      ) : (
        <>
          {canManage && (
            <div className="flex flex-wrap justify-end gap-2">
              {importButton}
              <Button variant="outline" onClick={() => (secretCount > 0 ? setPasswordFor("export") : void exportAll())}>
                <Download className="mr-2 size-4" />
                Export
              </Button>
              <Button onClick={() => setEditing("new")} data-tour="env-add">
                <Plus className="mr-2 size-4" />
                Add environment
              </Button>
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {environments.map((env) => (
              <Card key={env.id}>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="flex items-center gap-2 text-base">
                    {env.name}
                    {env.isDefault && <Badge variant="secondary">Default</Badge>}
                  </CardTitle>
                  {canManage && (
                    <div className="flex gap-1">
                      {!env.isDefault && (
                        <Button
                          data-tour="env-default"
                          size="icon"
                          variant="ghost"
                          aria-label={`Make ${env.name} the default`}
                          title="Make default"
                          onClick={() => void makeDefault(env)}
                        >
                          <Star className="size-4" />
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Duplicate ${env.name}`}
                        title="Duplicate"
                        onClick={() => void duplicate(env)}
                      >
                        <Copy className="size-4" />
                      </Button>
                      <Button size="icon" variant="ghost" aria-label={`Edit ${env.name}`} onClick={() => setEditing(env)}>
                        <Pencil className="size-4" />
                      </Button>
                      <Button size="icon" variant="ghost" aria-label={`Delete ${env.name}`} onClick={() => setDeleting(env)}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {/* Only the sites it has, each with its start page after the URL. */}
                  {!env.webBaseUrl && !env.adminBaseUrl && !env.apiBaseUrl && (
                    <p className="text-muted-foreground">No base URL yet</p>
                  )}
                  <SiteLine icon={Globe} label="Web" url={env.webBaseUrl} start={env.startPath} />
                  <SiteLine icon={ShieldCheck} label="Admin" url={env.adminBaseUrl} start={env.adminStartPath} />
                  <SiteLine icon={Server} label="API" url={env.apiBaseUrl} />
                  <VariableSummary
                    variables={env.variables}
                    missing={missingVariables(env.variables, environments.filter((other) => other.id !== env.id))}
                  />
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}

      <EnvironmentDialog
        projectId={projectId}
        environment={editing}
        onClose={() => setEditing(null)}
        platforms={platforms}
        otherEnvironments={environments}
      />

      {passwordFor && (
        <SecretsPasswordDialog
          mode={passwordFor === "export" ? "export" : "import"}
          onClose={() => setPasswordFor(null)}
          onSubmit={(password) =>
            passwordFor === "export" ? exportAll(password) : importFile(passwordFor, password)
          }
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? ""}?`}
        description="Past runs keep its name. New runs can no longer use it."
        onConfirm={handleDelete}
      />
    </div>
  );
}

/** A site's base URL, with its start page in grey after it; nothing when unset. */
function SiteLine({
  icon: Icon,
  label,
  url,
  start,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  url: string | null;
  start?: string | null;
}) {
  if (!url) return null;
  const showStart = !!start && start !== "/";
  return (
    <p className="flex min-w-0 items-center gap-2">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="w-11 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate font-mono text-xs" title={start ? `${url} (starts at ${start})` : url}>
        {showStart ? url.replace(/\/+$/, "") : url}
        {showStart && <span className="text-muted-foreground">{start}</span>}
      </span>
    </p>
  );
}

/**
 * The variables in one line — how many, how many secrets lack a value, how
 * many other environments have that this one lacks — opened on demand to
 * list them, so a long list doesn't swamp the card.
 */
function VariableSummary({
  variables,
  missing,
}: {
  variables: RunEnvironmentDto["variables"];
  missing: { key: string }[];
}) {
  const [open, setOpen] = useState(false);
  const empty = variables.filter((v) => v.secret && v.empty).length;
  if (variables.length === 0 && missing.length === 0) return null;
  return (
    <div className="space-y-2 border-t pt-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-sm text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <KeyRound className="size-4 shrink-0 text-muted-foreground" />
        <span>
          {variables.length} variable{variables.length === 1 ? "" : "s"}
        </span>
        {empty > 0 && <span className="text-destructive">· {empty} with no value</span>}
        {missing.length > 0 && (
          <span className="text-status-blocked" title="Variables other environments have and this one lacks">
            · {missing.length} missing
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-0.5 text-muted-foreground">
          {open ? "Hide" : "Show"}
          <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
        </span>
      </button>
      {open && (
        <div className="space-y-2">
          {variables.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {variables.map((v) => (
                <Badge
                  key={v.key}
                  variant="outline"
                  className={
                    v.secret && v.empty
                      ? "gap-1 border-destructive font-mono text-destructive"
                      : "gap-1 font-mono"
                  }
                  title={v.secret && v.empty ? `${v.key} has no value — edit to fill it in` : undefined}
                >
                  {v.secret && <KeyRound className="size-3" />}
                  {v.key}
                  {v.secret && v.empty && <span className="font-sans">· no value</span>}
                </Badge>
              ))}
            </div>
          )}
          {missing.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-status-blocked">Missing compared with other environments</p>
              <div className="flex flex-wrap gap-1">
                {missing.map((m) => (
                  <Badge
                    key={m.key}
                    variant="outline"
                    className="border-dashed border-status-blocked/50 font-mono text-status-blocked"
                  >
                    {m.key}
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type VariableRow = { key: string; value: string; secret: boolean; stored: boolean; group: RunVariableGroup | null };

type SectionKey = RunVariableGroup | "SHARED";
const SECTIONS: { key: SectionKey; title: string; icon: typeof Globe; hint: string }[] = [
  { key: "WEB", title: "Web site", icon: Globe, hint: "Web cases open this site." },
  { key: "ADMIN", title: "Admin site", icon: ShieldCheck, hint: "Only if the project has one: Web cases whose Site is Admin open it." },
  { key: "API", title: "API", icon: Server, hint: "API cases send their requests here." },
  { key: "SHARED", title: "Shared variables", icon: KeyRound, hint: "Used by more than one site, e.g. a customer ID." },
];
const groupOf = (key: SectionKey): RunVariableGroup | null => (key === "SHARED" ? null : key);

/**
 * Add or edit one environment. Also used by the project form, which may not
 * have a project yet: given `onDraft`, a new environment is handed back
 * instead of saved, for the project to create along with itself.
 *
 * Laid out by site: each has its base URL, start page and the variables its
 * scripts use. Scripts read every variable as `vars.NAME` whatever its site.
 */
export function EnvironmentDialog({
  projectId,
  environment,
  onClose,
  onCreated,
  onDraft,
  suggestedName = "SIT",
  platforms,
  otherEnvironments = [],
  suggestedVariables = [],
}: {
  projectId?: string;
  environment: RunEnvironmentDto | "new" | null;
  onClose: () => void;
  /** Called with the environment just added. */
  onCreated?: (environment: RunEnvironmentDto) => void;
  /** Called instead of saving a new environment. */
  onDraft?: (input: RunEnvironmentOutput) => void;
  suggestedName?: string;
  /** The project's platforms: a site's section shows when it is tested, or already filled in. */
  platforms?: Platform[];
  /** The project's other environments, to point out variables this one lacks. */
  otherEnvironments?: RunEnvironmentDto[];
  /** What the test case it is added for needs, to add with a click. */
  suggestedVariables?: SuggestedVariable[];
}) {
  const router = useRouter();
  const [openFor, setOpenFor] = useState<RunEnvironmentDto | "new" | null>(null);
  const [name, setName] = useState("");
  const [webBaseUrl, setWebBaseUrl] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState("");
  const [adminBaseUrl, setAdminBaseUrl] = useState("");
  const [startPath, setStartPath] = useState("");
  const [adminStartPath, setAdminStartPath] = useState("");
  const [variables, setVariables] = useState<VariableRow[]>([]);
  const [saving, setSaving] = useState(false);

  // Load the form whenever a different environment is opened.
  if (environment !== openFor) {
    setOpenFor(environment);
    const existing = environment !== "new" ? environment : null;
    setName(existing?.name ?? (environment === "new" ? suggestedName : ""));
    setWebBaseUrl(existing?.webBaseUrl ?? "");
    setApiBaseUrl(existing?.apiBaseUrl ?? "");
    setAdminBaseUrl(existing?.adminBaseUrl ?? "");
    setStartPath(existing?.startPath ?? "");
    setAdminStartPath(existing?.adminStartPath ?? "");
    setVariables(
      existing?.variables.map((v) => ({
        key: v.key,
        value: v.value ?? "",
        secret: v.secret,
        group: v.group,
        // A blank secret (e.g. from a copied environment) has nothing to
        // keep: it must be typed in, not left "unchanged".
        stored: !(v.secret && v.empty),
      })) ?? [],
    );
  }

  const postmanInput = useRef<HTMLInputElement>(null);
  /**
   * A Postman environment export, read here into the API section: its
   * variables added (or updated, by name), and the base URL filled in when
   * it is blank. Nothing is saved until Save.
   */
  async function importPostman(file: File) {
    let found;
    try {
      found = readPostmanEnvironment(await file.text());
    } catch (error) {
      toast.error(errorMessage(error));
      return;
    }
    const keys = new Set(variables.map((v) => v.key.trim().toUpperCase()));
    const updated = found.variables.filter((v) => keys.has(v.key)).length;
    setVariables((rows) => {
      const next = rows.map((row) => {
        const match = found.variables.find((v) => v.key === row.key.trim().toUpperCase());
        // Same name: the file's value, with a stored secret staying secret.
        return match ? { ...row, value: match.value, secret: row.secret || match.secret } : row;
      });
      const added = found.variables
        .filter((v) => !keys.has(v.key))
        .map((v) => ({ key: v.key, value: v.value, secret: v.secret, stored: false, group: "API" as const }));
      return [...next, ...added];
    });
    const filledBaseUrl = !apiBaseUrl.trim() && found.baseUrl;
    if (filledBaseUrl) setApiBaseUrl(found.baseUrl!);
    const added = found.variables.length - updated;
    const skipped = skippedSummary(found.skipped);
    const done = [
      added && `${added} added`,
      updated && `${updated} updated`,
      filledBaseUrl && "base URL set",
    ].filter(Boolean);
    if (!done.length) {
      toast.error("Nothing to import", { description: skipped ? `Skipped ${skipped}` : undefined });
      return;
    }
    toast.success(`Variables imported: ${done.join(", ")}`, {
      description: `${skipped ? `Skipped ${skipped}. ` : ""}Save to keep them.`,
    });
  }

  function update(index: number, patch: Partial<VariableRow>) {
    setVariables((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }
  function add(row: Partial<VariableRow>) {
    setVariables((rows) => [...rows, { key: "", value: "", secret: false, stored: false, group: null, ...row }]);
  }

  const others = otherEnvironments.filter((env) => environment === "new" || env.id !== environment?.id);
  const missing = missingVariables(variables.filter((v) => v.key.trim()), others);
  // Not offered twice: once added, or already offered as missing.
  const haveKeys = new Set([...variables.map((v) => v.key.trim().toUpperCase()), ...missing.map((m) => m.key)]);
  const suggested = suggestedVariables.filter((v) => !haveKeys.has(v.key));

  const tested = (platform: Platform) => !platforms || platforms.includes(platform);
  const shown: Record<SectionKey, boolean> = {
    WEB: tested("WEB") || !!webBaseUrl || variables.some((v) => v.group === "WEB"),
    ADMIN: tested("WEB") || !!adminBaseUrl || variables.some((v) => v.group === "ADMIN"),
    API: tested("API") || !!apiBaseUrl || variables.some((v) => v.group === "API"),
    SHARED: true,
  };
  const visibleSections = SECTIONS.filter((section) => shown[section.key]);

  async function handleSave() {
    const blankSecret = variables.find((v) => v.key.trim() && v.secret && !v.stored && v.value === "");
    if (blankSecret) {
      toast.error(`Give ${blankSecret.key.trim().toUpperCase()} a value`);
      return;
    }
    setSaving(true);
    try {
      const body = {
        name,
        webBaseUrl: webBaseUrl || null,
        apiBaseUrl: apiBaseUrl || null,
        adminBaseUrl: adminBaseUrl || null,
        startPath: startPath || null,
        adminStartPath: adminStartPath || null,
        variables: variables
          .filter((v) => v.key.trim())
          .map((v) => ({
            key: v.key.trim().toUpperCase(),
            // A stored secret left blank keeps its value.
            value: v.secret && v.stored && v.value === "" ? null : v.value,
            secret: v.secret,
            group: v.group,
          })),
      };
      if (environment === "new" && onDraft) {
        // Checked here, as the server would: the draft is not sent until the
        // project is, and a mistake found then would be far from its field.
        const parsed = runEnvironmentSchema.safeParse(body);
        if (!parsed.success) {
          toast.error(parsed.error.issues[0]?.message ?? "Check the environment's fields");
          return;
        }
        onDraft(parsed.data);
        onClose();
        return;
      }
      if (environment === "new") {
        const created = await api.post<RunEnvironmentDto>(`/api/projects/${projectId}/run-environments`, body);
        toast.success("Environment added");
        onCreated?.(created);
      } else if (environment) {
        await api.patch(`/api/run-environments/${environment.id}`, body);
        toast.success("Environment saved");
      }
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const site = (key: SectionKey) => {
    switch (key) {
      case "WEB":
        return { url: webBaseUrl, setUrl: setWebBaseUrl, start: startPath, setStart: setStartPath, placeholder: "https://sit.example.com", startPlaceholder: "/kh/login" };
      case "ADMIN":
        return { url: adminBaseUrl, setUrl: setAdminBaseUrl, start: adminStartPath, setStart: setAdminStartPath, placeholder: "https://sit-admin.example.com", startPlaceholder: "/login" };
      case "API":
        return { url: apiBaseUrl, setUrl: setApiBaseUrl, start: null, setStart: null, placeholder: "https://sit-api.example.com/v1", startPlaceholder: "" };
      default:
        return null;
    }
  };

  return (
    <Dialog open={environment !== null} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{environment === "new" ? "Add environment" : "Edit environment"}</DialogTitle>
          <DialogDescription>
            One stage of the product (SIT, UAT, PRO) with its sites and test accounts. Scripts read the
            same names in every environment, so <code className="font-mono">page.goto(&quot;/login&quot;)</code>{" "}
            and <code className="font-mono">vars.LOGIN_ID</code> work in each.
          </DialogDescription>
        </DialogHeader>

        <div className="-m-1 grid max-h-[65vh] gap-4 overflow-y-auto p-1">
          <div className="space-y-2">
            <Label htmlFor="env-name">Name</Label>
            <Input id="env-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="SIT" />
          </div>

          {visibleSections.map((section) => {
            const fields = site(section.key);
            const Icon = section.icon;
            const rows = variables
              .map((row, index) => ({ row, index }))
              .filter(({ row }) => row.group === groupOf(section.key));
            const missingHere = missing.filter((m) => m.group === groupOf(section.key));
            const suggestedHere = suggested.filter((v) => v.group === groupOf(section.key));
            return (
              <section key={section.key} className="space-y-3 rounded-lg border p-3">
                <div className="flex items-start gap-2">
                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium">{section.title}</h3>
                    <p className="text-xs text-muted-foreground">{section.hint}</p>
                  </div>
                  {section.key === "API" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 shrink-0 px-2 text-xs"
                      title="Read the variables of a Postman environment export (.postman_environment.json)"
                      onClick={() => postmanInput.current?.click()}
                    >
                      <Upload className="mr-1 size-3.5" />
                      Import Postman
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 shrink-0 px-2 text-xs"
                    onClick={() => add({ group: groupOf(section.key) })}
                  >
                    <Plus className="mr-1 size-3.5" />
                    Variable
                  </Button>
                </div>

                {fields && (
                  <div className={fields.setStart ? "grid gap-3 sm:grid-cols-[1.6fr_1fr]" : "grid gap-3"}>
                    <div className="space-y-1.5">
                      <Label htmlFor={`env-${section.key}-url`} className="text-xs text-muted-foreground">Base URL</Label>
                      <Input
                        id={`env-${section.key}-url`}
                        value={fields.url}
                        onChange={(e) => fields.setUrl(e.target.value)}
                        placeholder={fields.placeholder}
                      />
                    </div>
                    {fields.setStart && (
                      <div className="space-y-1.5">
                        <Label htmlFor={`env-${section.key}-start`} className="text-xs text-muted-foreground">
                          Start page
                        </Label>
                        <Input
                          id={`env-${section.key}-start`}
                          value={fields.start ?? ""}
                          onChange={(e) => fields.setStart?.(e.target.value)}
                          placeholder={fields.startPlaceholder}
                          title="Where tests usually begin, often the login page. The AI opens it first when writing scripts or exploring; blank means /."
                          className="font-mono"
                        />
                      </div>
                    )}
                  </div>
                )}

                {rows.length > 0 && (
                  <div className="space-y-2">
                    {rows.map(({ row, index }) => (
                      <VariableField
                        key={index}
                        row={row}
                        onChange={(patch) => update(index, patch)}
                        onRemove={() => setVariables((list) => list.filter((_, i) => i !== index))}
                        sections={visibleSections}
                      />
                    ))}
                  </div>
                )}

                {suggestedHere.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-primary/5 px-2 py-1.5 text-xs">
                    <span className="text-muted-foreground">This test case needs:</span>
                    {suggestedHere.map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        className="rounded border border-primary/30 bg-background px-1.5 py-0.5 font-mono hover:bg-muted"
                        title={`${v.why} Add ${v.key}${v.secret ? " as a secret" : ""}.`}
                        onClick={() => add({ key: v.key, secret: v.secret, group: v.group })}
                      >
                        + {v.key}
                      </button>
                    ))}
                    {suggestedHere.length > 1 && (
                      <button
                        type="button"
                        className="px-1 font-medium text-primary hover:underline"
                        onClick={() => suggestedHere.forEach((v) => add({ key: v.key, secret: v.secret, group: v.group }))}
                      >
                        Add all
                      </button>
                    )}
                  </div>
                )}

                {missingHere.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-status-blocked/10 px-2 py-1.5 text-xs">
                    <span className="text-status-blocked">Missing here, set in {missingHere[0]!.from}:</span>
                    {missingHere.map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        className="rounded border border-status-blocked/30 bg-background px-1.5 py-0.5 font-mono hover:bg-muted"
                        title={`Add ${m.key} to this environment`}
                        onClick={() => add({ key: m.key, secret: m.secret, group: m.group })}
                      >
                        + {m.key}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            );
          })}

          <input
            ref={postmanInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importPostman(file);
            }}
          />

          <p className="text-xs text-muted-foreground">
            Scripts read every variable as <code className="font-mono">vars.NAME</code>, whichever site it is under.
            Secret values are encrypted and never shown again; leave one blank to keep it. Use test accounts, not real
            ones.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving || !name.trim()} onClick={() => void handleSave()}>
            {saving && <Loader2 className="mr-2 size-4 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One variable: name, value, secret, and a menu to move it to another site or remove it. */
function VariableField({
  row,
  onChange,
  onRemove,
  sections,
}: {
  row: VariableRow;
  onChange: (patch: Partial<VariableRow>) => void;
  onRemove: () => void;
  sections: typeof SECTIONS;
}) {
  const here = row.group ?? "SHARED";
  return (
    <div className="grid grid-cols-[1fr_1.3fr_auto_auto] items-center gap-2">
      <Input
        aria-label="Variable name"
        className="font-mono text-xs"
        placeholder="USER_EMAIL"
        value={row.key}
        onChange={(e) => onChange({ key: e.target.value.toUpperCase() })}
      />
      <Input
        aria-label="Value"
        type={row.secret ? "password" : "text"}
        autoComplete="off"
        placeholder={
          row.secret && row.stored ? "•••••• (unchanged)" : row.secret && row.key.trim() ? "No value — enter one" : "value"
        }
        className={row.secret && !row.stored && row.value === "" && row.key.trim() ? "border-destructive" : undefined}
        value={row.value}
        onChange={(e) => onChange({ value: e.target.value })}
      />
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Checkbox checked={row.secret} onCheckedChange={(checked) => onChange({ secret: checked === true })} />
        Secret
      </label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={`More for ${row.key || "variable"}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {sections
            .filter((section) => section.key !== here)
            .map((section) => (
              <DropdownMenuItem key={section.key} onSelect={() => onChange({ group: groupOf(section.key) })}>
                <ArrowRightLeft className="mr-2 size-4" />
                Move to {section.title}
              </DropdownMenuItem>
            ))}
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onRemove}>
            <X className="mr-2 size-4" />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * One environment, opened for editing where it is used: before a run, to
 * check its base URLs and variables, and after one, when a failure points at
 * a wrong URL or variable. The list is fetched on opening, so the form starts
 * from what is saved now.
 */
export function EditEnvironmentButton({
  projectId,
  environmentId,
  iconOnly = false,
}: {
  projectId: string;
  environmentId: string;
  /** A square icon button, to sit beside an environment picker. */
  iconOnly?: boolean;
}) {
  const [environments, setEnvironments] = useState<RunEnvironmentDto[] | null>(null);
  const [loading, setLoading] = useState(false);
  const editing = environments?.find((env) => env.id === environmentId) ?? null;

  async function open() {
    setLoading(true);
    try {
      const list = await api.get<RunEnvironmentDto[]>(`/api/projects/${projectId}/run-environments`);
      if (!list.some((env) => env.id === environmentId)) {
        toast.error("This environment has been deleted.");
        return;
      }
      setEnvironments(list);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  const icon = loading ? <Loader2 className="size-4 animate-spin" /> : <Pencil className="size-4" />;

  return (
    <>
      {iconOnly ? (
        <Button
          variant="outline"
          size="icon"
          className="size-9"
          disabled={loading}
          onClick={() => void open()}
          aria-label="Edit environment"
          title="Edit environment: base URLs and variables"
        >
          {icon}
        </Button>
      ) : (
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void open()}>
          <span className="mr-2">{icon}</span>
          Edit environment
        </Button>
      )}
      <EnvironmentDialog
        projectId={projectId}
        environment={editing}
        onClose={() => setEnvironments(null)}
        otherEnvironments={environments?.filter((env) => env.id !== environmentId)}
      />
    </>
  );
}
