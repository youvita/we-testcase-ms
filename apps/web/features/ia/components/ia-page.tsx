"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import type { IaDto, RequirementDocDto } from "@wetestcase/dto";

import { IaPanel } from "./ia-panel";

const POLL_MS = 3000;

/**
 * The IA page: the IA panel, refreshed while the AI drafts it. Generating it
 * from the PRD and FRD stays under Documents, where they are picked.
 */
export function IaPage({
  projectId,
  ia,
  docs,
  canManage,
  drafting,
}: {
  projectId: string;
  ia: IaDto;
  docs: RequirementDocDto[];
  canManage: boolean;
  /** The AI is drafting the IA right now. */
  drafting: boolean;
}) {
  const router = useRouter();
  const wasDrafting = useRef(drafting);

  useEffect(() => {
    if (wasDrafting.current && !drafting) {
      toast.success(ia.proposal ? "The IA draft is ready to review" : "The AI finished drafting the IA");
    }
    wasDrafting.current = drafting;
    if (!drafting) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [drafting, ia.proposal, router]);

  return (
    <IaPanel
      projectId={projectId}
      ia={ia}
      docs={docs}
      canManage={canManage}
      drafting={drafting}
      onGenerate={() => router.push(`/projects/${projectId}/requirements?generate=ia`)}
    />
  );
}
