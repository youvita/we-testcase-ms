"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Braces, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScriptEditor } from "@/features/automation/components/script-editor";
import { helperNames } from "@/features/automation/script-types";
import { api, errorMessage } from "@/utils/api-client";
import type { RunEnvironmentDto } from "@wetestcase/dto";

const EXAMPLE = `// Put before every script in this project. Scripts call these by name.
const crypto = await import("node:crypto");

const encryptBody = (body: unknown) => {
  const key = Buffer.from(vars.CLIENT_AES_KEY, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-128-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(body), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { enc_data: \`\${iv.toString("base64")}.\${data.toString("base64")}\` };
};`;

/**
 * The project's shared helpers: code the runner puts before every script, so
 * what every script needs (an encrypted body, a token) is written once.
 */
export function ScriptHelpersCard({
  projectId,
  code: savedCode,
  updatedAt,
  environments,
  canManage,
}: {
  projectId: string;
  code: string;
  updatedAt: string | null;
  environments: RunEnvironmentDto[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState(savedCode);
  const [saving, setSaving] = useState(false);
  const names = helperNames(savedCode);
  const dirty = code.trim() !== savedCode.trim();

  function openEditor() {
    setCode(savedCode);
    setOpen(true);
  }

  async function save() {
    setSaving(true);
    try {
      await api.put(`/api/projects/${projectId}/scripts/helpers`, { code });
      toast.success(code.trim() ? "Shared helpers saved — the next run uses them" : "Shared helpers removed");
      setOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-base">
            <Braces className="size-4" />
            Shared helpers
          </CardTitle>
          <CardDescription>
            Code put before every script in this project — encrypting a body, getting a token — so scripts call it
            instead of each carrying a copy. The AI calls them too.
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={openEditor}>
          <Pencil className="size-3.5" />
          {canManage ? (savedCode ? "Edit" : "Add helpers") : "View"}
        </Button>
      </CardHeader>
      {savedCode && (
        <CardContent className="text-sm text-muted-foreground">
          {names.length ? (
            <>
              Scripts can call{" "}
              {names.map((name, index) => (
                <span key={name}>
                  {index > 0 && ", "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">{name}</code>
                </span>
              ))}
              .
            </>
          ) : (
            `${savedCode.split("\n").length} lines run before every script.`
          )}
          {updatedAt && <span> Updated {new Date(updatedAt).toLocaleString()}.</span>}
        </CardContent>
      )}

      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Shared helpers</DialogTitle>
            <DialogDescription>
              The runner puts this code before every script in the project, in the same test, so it can use{" "}
              <code>request</code>, <code>expect</code>, <code>vars</code> and <code>env</code> like a script (
              <code>page</code> only in Web cases). No <code>import</code> or <code>export</code>: load a module with{" "}
              <code>await import(&quot;node:crypto&quot;)</code>. Keep keys and secrets in environment variables (
              <code>vars.NAME</code>), never here.
            </DialogDescription>
          </DialogHeader>
          <ScriptEditor
            value={code}
            onChange={setCode}
            platform="WEB"
            modelPath="file:///shared-helpers.ts"
            variables={environments.flatMap((env) => env.variables)}
            readOnly={!canManage}
            placeholder={EXAMPLE}
            onSave={canManage ? () => dirty && !saving && void save() : undefined}
          />
          {canManage && (
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
                Cancel
              </Button>
              <Button onClick={() => void save()} disabled={saving || !dirty}>
                {saving && <Loader2 className="size-4 animate-spin" />}
                Save
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
