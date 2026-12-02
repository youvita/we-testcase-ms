"use client";

import { useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import type { Platform, RunEnvironmentDto } from "@wetestcase/dto";

import { Button } from "@/components/ui/button";
import type { SuggestedVariable } from "@/utils/case-variables";

import { EnvironmentDialog } from "./environments-panel";

/**
 * When something needs an environment and the project has none: add one right
 * here, without leaving what you were doing, or go to the Environments page.
 */
export function NoEnvironmentHint({
  projectId,
  children = "",
  platforms,
  suggestedVariables,
  onAdded,
}: {
  projectId: string;
  /** What the environment needs, after "Add an environment first". */
  children?: React.ReactNode;
  /** Which sites' sections the form shows; all when left out. */
  platforms?: Platform[];
  /** What the test case it is added for needs, offered in the form. */
  suggestedVariables?: SuggestedVariable[];
  /** The environment just added: pick it where it is needed. The page refreshes too. */
  onAdded?: (environment: RunEnvironmentDto) => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-2 text-sm text-muted-foreground">
      <p>Add an environment first{children}.</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" size="sm" onClick={() => setAdding(true)}>
          <Plus className="mr-1.5 size-4" />
          Add environment
        </Button>
        <span className="text-xs">
          or manage them on the{" "}
          <Link href={`/projects/${projectId}/environments`} className="text-primary hover:underline">
            Environments
          </Link>{" "}
          page
        </span>
      </div>
      <EnvironmentDialog
        projectId={projectId}
        environment={adding ? "new" : null}
        onClose={() => setAdding(false)}
        onCreated={onAdded}
        platforms={platforms}
        suggestedVariables={suggestedVariables}
      />
    </div>
  );
}
