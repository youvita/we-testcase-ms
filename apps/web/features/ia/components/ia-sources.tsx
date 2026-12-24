"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";

import type { IaSourceDto } from "@wetestcase/dto";

const label = (source: IaSourceDto) => (source.version > 1 ? `${source.title} (v${source.version})` : source.title);

/** The title, its development request number ("DR-261224-003") in bold. */
function Title({ source }: { source: IaSourceDto }) {
  const text = label(source);
  const id = /^DR-\d+-\d+/i.exec(text)?.[0];
  if (!id) return text;
  return (
    <>
      <span className="font-semibold tabular-nums text-foreground">{id}</span>
      {text.slice(id.length)}
    </>
  );
}

/** The documents an IA version was drafted from: one by its name, several as a count that opens the list. */
export function IaSources({ sources }: { sources: IaSourceDto[] }) {
  const [open, setOpen] = useState(false);
  if (!sources.length) return null;
  const undone = sources.filter((source) => source.undone).length;

  if (sources.length === 1) {
    return (
      <p className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
        <FileText className="size-4 shrink-0" />
        <span className="min-w-0 truncate" title={label(sources[0]!)}>
          From <Title source={sources[0]!} />
        </span>
        {undone > 0 && <span className="shrink-0">· undone since</span>}
      </p>
    );
  }
  return (
    <div className="min-w-0 space-y-1.5 text-sm text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1.5 hover:text-foreground hover:underline"
        onClick={() => setOpen((value) => !value)}
      >
        <FileText className="size-4 shrink-0" />
        From {sources.length} documents{undone > 0 && ` · ${undone} undone since`}
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
      </button>
      {open && (
        <ul className="space-y-1 pl-6">
          {sources.map((source) => (
            <li key={`${source.docId}:${source.version}`} className="flex min-w-0 gap-1.5">
              <span className="min-w-0 truncate" title={label(source)}>
                <Title source={source} />
              </span>
              {source.undone && <span className="shrink-0">· undone since</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
