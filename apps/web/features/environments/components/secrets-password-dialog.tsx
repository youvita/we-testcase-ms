"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/utils/api-client";

const TEXT = {
  export: {
    title: "Export environments",
    description:
      "Choose a password to include the secret values, encrypted. You need the same password to import them; it cannot be recovered.",
    submit: "Export",
    without: "Export without secrets",
  },
  import: {
    title: "Import environments",
    description: "This file has encrypted secret values. Enter the password chosen when it was exported.",
    submit: "Import",
    without: "Import without secrets",
  },
};

/** The password for an environments file's secrets, or going on without them. */
export function SecretsPasswordDialog({
  mode,
  onClose,
  onSubmit,
}: {
  mode: "export" | "import";
  onClose: () => void;
  /** Undefined password: leave the secrets out. A rejection is shown here. */
  onSubmit: (password?: string) => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = TEXT[mode];

  async function submit(value?: string) {
    if (mode === "export" && value !== undefined) {
      if (value.length < 8) return setError("Use at least 8 characters");
      if (value !== repeat) return setError("The passwords do not match");
    }
    setError(null);
    setBusy(true);
    try {
      await onSubmit(value);
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(password);
          }}
        >
          <DialogHeader>
            <DialogTitle>{text.title}</DialogTitle>
            <DialogDescription>{text.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="env-file-password">Password</Label>
            <Input
              id="env-file-password"
              type="password"
              autoComplete="new-password"
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          {mode === "export" && (
            <div className="space-y-2">
              <Label htmlFor="env-file-repeat">Repeat password</Label>
              <Input
                id="env-file-repeat"
                type="password"
                autoComplete="new-password"
                value={repeat}
                onChange={(event) => setRepeat(event.target.value)}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void submit()}>
              {text.without}
            </Button>
            <Button type="submit" disabled={busy || !password}>
              {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
              {text.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
