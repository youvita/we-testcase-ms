"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import type { Platform, RunEnvironmentDto } from "@wetestcase/dto";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { SuggestedVariable } from "@/utils/case-variables";

import { EnvironmentDialog } from "./environments-panel";

/**
 * Picking an environment, with its form one click away: fix a base URL or a
 * variable right where the case runs, instead of on the Environments page.
 */
export function EnvironmentSelect({
  projectId,
  environments,
  value,
  onChange,
  platforms,
  suggestedVariables,
}: {
  projectId: string;
  environments: RunEnvironmentDto[];
  value: string;
  onChange: (environmentId: string) => void;
  /** Which sites' sections the form shows; all when left out. */
  platforms?: Platform[];
  /** What the test case needs from an environment, to add with a click. */
  suggestedVariables?: SuggestedVariable[];
}) {
  const [editing, setEditing] = useState<RunEnvironmentDto | null>(null);
  const selected = environments.find((env) => env.id === value) ?? null;
  return (
    <div className="flex gap-2">
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="min-w-0 flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {environments.map((env) => (
            <SelectItem key={env.id} value={env.id}>
              {env.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        variant="outline"
        disabled={!selected}
        title={selected ? `Edit ${selected.name}: base URLs and variables` : undefined}
        onClick={() => setEditing(selected)}
      >
        <Pencil className="mr-1.5 size-4" />
        Edit
      </Button>
      <EnvironmentDialog
        projectId={projectId}
        environment={editing}
        onClose={() => setEditing(null)}
        platforms={platforms}
        otherEnvironments={environments.filter((env) => env.id !== editing?.id)}
        suggestedVariables={suggestedVariables}
      />
    </div>
  );
}
