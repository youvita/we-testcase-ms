"use client";

import { useCallback, useEffect, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { withBasePath } from "@/lib/base-path";

/**
 * Read and write list state (filters, sort, page) through the URL.
 *
 * Keeping filters in the URL means the server component re-renders with fresh
 * data, and a filtered view stays shareable and survives a refresh.
 */
export function useQueryParams({ rememberAs }: { rememberAs?: string } = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const current = searchParams.toString();

  // Also on arrival, so a shared link's filters are remembered too.
  useEffect(() => {
    if (rememberAs) rememberQuery(rememberAs, pathname, current);
  }, [rememberAs, pathname, current]);

  const get = useCallback(
    (key: string, fallback = "") => searchParams.get(key) ?? fallback,
    [searchParams],
  );

  /**
   * Merge `updates` into the query string. A value of `null`, `""` or `"ALL"`
   * removes the key so the URL stays clean.
   */
  const setParams = useCallback(
    (updates: Record<string, string | number | null | undefined>) => {
      const next = new URLSearchParams(searchParams.toString());

      for (const [key, value] of Object.entries(updates)) {
        if (
          value === null ||
          value === undefined ||
          value === "" ||
          value === "ALL"
        ) {
          next.delete(key);
        } else {
          next.set(key, String(value));
        }
      }

      // Any change other than paging should return to page 1, otherwise a
      // narrower filter can leave the user stranded on an empty page.
      if (!("page" in updates)) next.delete("page");

      const query = next.toString();
      // Before navigating: the page restores a remembered query when it
      // opens bare, so clearing the filters must forget them first.
      if (rememberAs) rememberQuery(rememberAs, pathname, query);
      startTransition(() => {
        router.replace(query ? `${pathname}?${query}` : pathname, {
          scroll: false,
        });
      });
    },
    [pathname, rememberAs, router, searchParams],
  );

  return { get, setParams, isPending, searchParams };
}

/**
 * Keep a list's query in a cookie for the browser session (no expiry), sent
 * only to that list's path — so its server page can reopen it as it was.
 * `usePathname()` leaves out the basePath (/cases in production), but the
 * browser matches a cookie's path against the real URL, so it goes back on.
 */
function rememberQuery(name: string, pathname: string, query: string) {
  const path = withBasePath(pathname);
  document.cookie = query
    ? `${name}=${encodeURIComponent(query)}; path=${path}; samesite=lax`
    : `${name}=; path=${path}; max-age=0; samesite=lax`;
}
