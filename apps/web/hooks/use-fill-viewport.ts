import { useEffect, useState } from "react";

/**
 * A max height that lets the element reach down to the bottom of the window,
 * less `reserve` px kept for what comes after it (e.g. page controls): for a
 * table that scrolls inside itself but should use the room the page has.
 * Measured from the element's place on the page, so scrolling doesn't change
 * it; re-measured when the window or the content above it changes size.
 * Never less than `min`; undefined until measured (the CSS fallback applies).
 */
export function useFillViewport<T extends HTMLElement>({ reserve, min = 320 }: { reserve: number; min?: number }) {
  // A callback ref, so an element shown later (after an empty state) is measured too.
  const [element, ref] = useState<T | null>(null);
  const [maxHeight, setMaxHeight] = useState<number>();

  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const top = element.getBoundingClientRect().top + window.scrollY;
      const next = Math.max(min, Math.floor(window.innerHeight - top - reserve));
      setMaxHeight((current) => (current === next ? current : next));
    };
    measure();
    window.addEventListener("resize", measure);
    // Filters, notices or panels above the element can move it down.
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => {
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, [element, reserve, min]);

  return { ref, maxHeight };
}
