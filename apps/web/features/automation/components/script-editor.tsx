"use client";

import { useEffect, useRef, useState } from "react";
import Editor, { loader, type BeforeMount, type Monaco, type OnMount } from "@monaco-editor/react";
import { Loader2 } from "lucide-react";

import {
  helperGlobals,
  MONACO_CDN,
  PLAYWRIGHT_TYPE_FILES,
  scriptGlobals,
} from "@/features/automation/script-types";

loader.config({ paths: { vs: MONACO_CDN } });

const LINE_HEIGHT = 18;
const MIN_LINES = 8;
const MAX_LINES = 28;

// TypeScript codes that are wrong about a script body, which runs inside an
// async test: top-level await, and a file with no imports or exports.
const IGNORED_DIAGNOSTICS = [1375, 1378, 1208];

type TypeScriptApi = Monaco["typescript"];

/** VS Code's light theme, with the current line filled grey rather than outlined. */
const THEME = "wetestcase-light";
const defineTheme: BeforeMount = (monaco) => {
  monaco.editor.defineTheme(THEME, {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.lineHighlightBackground": "#e2e8f0",
      "editor.lineHighlightBorder": "#00000000",
    },
  });
};

/** Set up TypeScript and load Playwright's types: once per page, shared by every editor. */
let setup: Promise<void> | null = null;
function setUpTypeScript(monaco: Monaco): Promise<void> {
  setup ??= (async () => {
    // 0.56 moved the TypeScript API from languages.typescript to the top level.
    const ts: TypeScriptApi =
      monaco.typescript ??
      (monaco.languages as unknown as { typescript: TypeScriptApi }).typescript;
    ts.typescriptDefaults.setCompilerOptions({
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
      // Every file a module, so top-level await is allowed.
      moduleDetection: 3,
      // Playwright's types use Symbol.asyncDispose.
      lib: ["esnext", "dom"],
      allowNonTsExtensions: true,
      strict: false,
      noImplicitAny: false,
    });
    ts.typescriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      diagnosticCodesToIgnore: IGNORED_DIAGNOSTICS,
    });

    // Without them the editor still highlights and checks syntax; it just
    // cannot suggest Playwright's methods.
    const files = await Promise.allSettled(
      PLAYWRIGHT_TYPE_FILES.map(async (file) => {
        const response = await fetch(file.url);
        if (!response.ok) throw new Error(`${file.url}: ${response.status}`);
        return { content: await response.text(), filePath: file.path };
      }),
    );
    const loaded = files.flatMap((f) => (f.status === "fulfilled" ? [f.value] : []));
    if (loaded.length < files.length) {
      console.warn("[script-editor] Playwright types did not all load; suggestions are limited.");
    }
    for (const lib of loaded) ts.typescriptDefaults.addExtraLib(lib.content, lib.filePath);
    // Playwright's types name Node's Buffer, which the browser does not have;
    // without it, e.g. page.screenshot() would be typed as any.
    ts.typescriptDefaults.addExtraLib(
      "interface Buffer extends Uint8Array { toString(encoding?: string): string }",
      "file:///node-shims.d.ts",
    );
  })();
  return setup;
}

/**
 * The Playwright script editor: VS Code's editor, with suggestions, hover
 * docs and type checking for what the runner puts in scope.
 */
export function ScriptEditor({
  value,
  onChange,
  platform,
  variables,
  readOnly,
  placeholder,
  onSave,
  onSelectLines,
  onExplain,
  helpers = "",
  modelPath,
}: {
  value: string;
  onChange: (value: string) => void;
  platform: "WEB" | "API";
  /** Every environment's variables, so vars. lists their names. */
  variables: { key: string; secret: boolean }[];
  readOnly: boolean;
  placeholder?: string;
  /** Ctrl/Cmd+S. */
  onSave?: () => void;
  /** The lines picked out (1-based), or null when nothing is selected. */
  onSelectLines?: (lines: { from: number; to: number } | null) => void;
  /** "Explain with AI" in the right-click menu, for the lines picked out. */
  onExplain?: (lines: { from: number; to: number } | null) => void;
  /** The project's shared helpers: their names are in scope in the script. */
  helpers?: string;
  /** The editor's model, when it is not a case's script (the helpers themselves). */
  modelPath?: string;
}) {
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [lines, setLines] = useState(() => value.split("\n").length);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const selectRef = useRef(onSelectLines);
  selectRef.current = onSelectLines;
  const explainRef = useRef(onExplain);
  explainRef.current = onExplain;

  // What is in scope follows the case's platform and the project's variables.
  const variableKey = variables.map((v) => `${v.key}:${v.secret}`).join(",");
  useEffect(() => {
    if (!monaco) return;
    const ts: TypeScriptApi =
      monaco.typescript ??
      (monaco.languages as unknown as { typescript: TypeScriptApi }).typescript;
    const lib = ts.typescriptDefaults.addExtraLib(
      scriptGlobals(platform, variables),
      "file:///script-globals.d.ts",
    );
    return () => lib.dispose();
    // variableKey stands for variables, which is a new array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monaco, platform, variableKey]);

  useEffect(() => {
    if (!monaco || !helpers.trim()) return;
    const ts: TypeScriptApi =
      monaco.typescript ??
      (monaco.languages as unknown as { typescript: TypeScriptApi }).typescript;
    const lib = ts.typescriptDefaults.addExtraLib(helperGlobals(helpers), "file:///script-helpers.d.ts");
    return () => lib.dispose();
  }, [monaco, helpers]);

  const handleMount: OnMount = (editor, instance) => {
    void setUpTypeScript(instance);
    setMonaco(instance);
    editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, () => saveRef.current?.());
    editor.onDidChangeModelContent(() => setLines(editor.getModel()?.getLineCount() ?? 1));

    // A selection ending at the start of a line does not take that line in.
    const picked = () => {
      const selection = editor.getSelection();
      if (!selection || selection.isEmpty()) return null;
      const to =
        selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
          ? selection.endLineNumber - 1
          : selection.endLineNumber;
      return { from: selection.startLineNumber, to };
    };
    editor.onDidChangeCursorSelection(() => selectRef.current?.(picked()));
    editor.addAction({
      id: "wetestcase.explain",
      label: "Explain with AI",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 0,
      run: () => explainRef.current?.(picked()),
    });
  };

  const height = Math.min(MAX_LINES, Math.max(MIN_LINES, lines + 1)) * LINE_HEIGHT + 16;

  return (
    <div className="overflow-hidden rounded-md border focus-within:ring-1 focus-within:ring-ring">
      <Editor
        height={height}
        language="typescript"
        // A path per platform: the model is TypeScript, not a loose script.
        path={modelPath ?? `file:///script.${platform.toLowerCase()}.ts`}
        value={value}
        onChange={(next) => onChange(next ?? "")}
        beforeMount={defineTheme}
        onMount={handleMount}
        theme={THEME}
        loading={
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Loading editor…
          </div>
        }
        options={{
          readOnly,
          placeholder,
          fontSize: 12,
          lineHeight: LINE_HEIGHT,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
          tabSize: 2,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          wordWrap: "on",
          automaticLayout: true,
          padding: { top: 8, bottom: 8 },
          lineNumbersMinChars: 3,
          renderLineHighlight: readOnly ? "none" : "line",
          fixedOverflowWidgets: true,
          scrollbar: { alwaysConsumeMouseWheel: false },
          ariaLabel: "Playwright script",
        }}
      />
    </div>
  );
}
