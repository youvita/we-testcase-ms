"use client";

import { useSyncExternalStore } from "react";

import { formatDate, formatDateTime } from "@/utils/format";

const subscribe = () => () => {};

/**
 * A date or time in the reader's own time zone. Formatted on the server it
 * would be in the server's (UTC on a deployment), 7 hours off in Cambodia, so
 * server-rendered pages use this instead of formatDateTime directly.
 *
 * The server and the browser's first pass render nothing, so the two agree;
 * the text appears as soon as the page is hydrated.
 */
export function LocalTime({
  value,
  dateOnly = false,
}: {
  value: Date | string | null | undefined;
  dateOnly?: boolean;
}) {
  const inBrowser = useSyncExternalStore(subscribe, () => true, () => false);
  if (!value) return <>—</>;
  const iso = typeof value === "string" ? value : value.toISOString();
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {inBrowser ? (dateOnly ? formatDate(iso) : formatDateTime(iso)) : ""}
    </time>
  );
}
