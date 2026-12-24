"use client";

import { Info } from "lucide-react";

import { ResetColumnsButton, useColumnLayout, type ColumnDef } from "@/components/shared/column-layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { Check, CheckId } from "@/utils/khqr";

import { LOOK } from "./status-look";

type Column = "check" | "result" | "reason";

const COLUMNS: ColumnDef<Column>[] = [
  { key: "check", label: "Check", width: 200, minWidth: 100 },
  { key: "result", label: "Result", width: 120, minWidth: 90 },
  { key: "reason", label: "Details", fill: true, from: "md" },
];
/** On a phone the details go under the check's name: a third column would be too narrow to read. */
const FROM_CLASS: Partial<Record<Column, string>> = { reason: "hidden md:table-cell" };

/** A problem each check finds, to explain it whatever its result. */
const EXAMPLES: Record<CheckId, string> = {
  qr: "There is no QR in the image, or more than one.",
  bom: "Hidden bytes (EF BB BF) before the payload. The text looks the same, but bank apps reject the QR.",
  start: "The QR is not a KHQR, e.g. it opens a website.",
  utf8: "The Khmer name was saved in another encoding, so its text is broken.",
  tlv: "An 8-character Khmer name is written as 5922 (its bytes) instead of 5908 (its characters).",
  required: "The merchant name, city or bank account is missing.",
  crc: "The amount was changed after the QR was made, without calculating the CRC again.",
  currency: "The currency code is 764 (Thai baht). Only 840 (USD) and 116 (KHR) are allowed.",
  amount: "The amount is 0, negative, or written as 1,000.",
  expiry: "The QR's expiry time has passed.",
};

/** Every check with its result and reason, one per row. */
export function ChecksTable({ checks }: { checks: Check[] }) {
  const layout = useColumnLayout("wtc:khqr-checks-layout", COLUMNS);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-base">Checks</CardTitle>
        <ResetColumnsButton layout={layout} className="-my-1.5" />
      </CardHeader>
      <CardContent>
        <Table {...layout.tableProps}>
          {layout.colgroup}
          <TableHeader>
            <TableRow className={cn("hover:bg-transparent", layout.headRowClassName)}>
              {layout.order.map((column) =>
                layout.head(column, COLUMNS.find((c) => c.key === column)!.label, FROM_CLASS[column]),
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {checks.map((check) => (
              <TableRow key={check.id} className="align-top">
                {layout.order.map((column) => (
                  <TableCell key={column} {...layout.cell(column, cn("align-top", FROM_CLASS[column]))}>
                    <Cell column={column} check={check} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Cell({ column, check }: { column: Column; check: Check }) {
  if (column === "check") {
    return (
      <>
        <span className="inline-flex items-center gap-1 font-medium">
          {check.title}
          <ExampleMark check={check} />
        </span>
        <span className="block text-muted-foreground [overflow-wrap:anywhere] md:hidden">{check.reason}</span>
      </>
    );
  }
  if (column === "reason") {
    return <span className="text-muted-foreground [overflow-wrap:anywhere]">{check.reason}</span>;
  }
  const look = LOOK[check.status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-semibold leading-5", look.text)}>
      <look.icon className="size-4 shrink-0" aria-hidden />
      {check.status}
    </span>
  );
}

/** Opened by a click rather than on hover, so it works on a phone too. */
function ExampleMark({ check }: { check: Check }) {
  return (
    <Popover>
      <PopoverTrigger
        className="-my-1 rounded-full p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Example of a problem: ${check.title}`}
        title="Example of a problem it finds"
      >
        <Info className="size-3.5" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-1 text-sm">
        <p className="font-medium">Example of a problem</p>
        <p className="text-muted-foreground">{EXAMPLES[check.id]}</p>
      </PopoverContent>
    </Popover>
  );
}
