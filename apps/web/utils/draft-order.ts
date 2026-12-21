const natural = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/**
 * Review drafts' order: by module, then by the TC ID each will get —
 * naturally, so TC-1.6 < TC-1.6.1 < TC-1.6.10 — then as they were written.
 */
export function compareDrafts(
  a: {
    moduleName: string;
    tcIdPrefix: string | null;
    defaultTcIdPrefix: string;
    createdAt: string;
  },
  b: {
    moduleName: string;
    tcIdPrefix: string | null;
    defaultTcIdPrefix: string;
    createdAt: string;
  },
): number {
  return (
    natural(a.moduleName, b.moduleName) ||
    natural(
      a.tcIdPrefix ?? a.defaultTcIdPrefix,
      b.tcIdPrefix ?? b.defaultTcIdPrefix,
    ) ||
    a.createdAt.localeCompare(b.createdAt)
  );
}
