"use client";

import Link from "next/link";
import { useState } from "react";
import { Compass, Copy, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ExportMenu } from "@/features/reports/components/export-menu";
import type { Platform, SubModuleOption } from "@/types";

import { ClientResultsDialog } from "./client-results-dialog";
import { CopyToProjectDialog } from "./copy-to-project-dialog";
import { ImportDialog } from "./import-dialog";
import { KeyCasesDialog } from "./key-cases-dialog";
import {
  TestCaseFormDialog,
  type ModuleOption,
} from "./test-case-form-dialog";

/**
 * "Excel" (export and import), "Explore the app", "Copy to project" and
 * "New test case" for the test case list header. Exploring opens on the
 * Requirements page, where its suggestions are reviewed as drafts; it is
 * offered only until the project has an IA, since explored cases follow no
 * IA item.
 *
 * Owns the dialogs so the page itself can stay a server component.
 */
export function TestCaseToolbar({
  projectId,
  modules,
  subModules,
  platforms,
  hasIa,
}: {
  projectId: string;
  modules: ModuleOption[];
  subModules: SubModuleOption[];
  platforms: Platform[];
  /** An IA is applied: cases come from it, so "Explore the app" is hidden. */
  hasIa: boolean;
}) {
  const [importOpen, setImportOpen] = useState(false);
  const [clientResultsOpen, setClientResultsOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);

  return (
    <>
      <span data-tour="cases-excel" className="inline-flex">
        <ExportMenu
          projectId={projectId}
          excelScope="cases"
          platforms={platforms}
          withListFilters
          onImport={() => setImportOpen(true)}
          onImportClientResults={() => setClientResultsOpen(true)}
        />
      </span>

      {/* For an app with no PRD or FRD (so no IA): suggests cases from its
          running pages. Explored cases carry no IA code, so once an IA is
          applied, cases come from it instead. */}
      {platforms.includes("WEB") && !hasIa && (
        <Button variant="outline" asChild>
          <Link href={`/projects/${projectId}/requirements?explore=1`}>
            <Compass className="mr-2 size-4" />
            Explore the app
          </Link>
        </Button>
      )}

      <KeyCasesDialog projectId={projectId} />

      <Button variant="outline" onClick={() => setCopyOpen(true)} data-tour="cases-copy">
        <Copy className="mr-2 size-4" />
        Copy to project
      </Button>

      {/* Enabled even with no modules: the dialog creates the first one itself,
          so a new project is not a dead end here. */}
      <Button onClick={() => setFormOpen(true)} data-tour="cases-new">
        <Plus className="mr-2 size-4" />
        New test case
      </Button>

      <ImportDialog
        projectId={projectId}
        open={importOpen}
        onOpenChange={setImportOpen}
      />

      <ClientResultsDialog
        projectId={projectId}
        open={clientResultsOpen}
        onOpenChange={setClientResultsOpen}
      />

      <CopyToProjectDialog
        projectId={projectId}
        modules={modules}
        open={copyOpen}
        onOpenChange={setCopyOpen}
      />

      <TestCaseFormDialog
        projectId={projectId}
        modules={modules}
        subModules={subModules}
        platforms={platforms}
        open={formOpen}
        onOpenChange={setFormOpen}
      />
    </>
  );
}
