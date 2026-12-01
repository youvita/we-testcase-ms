/**
 * The client's own test date on an imported result. The import keeps it in
 * the comment ("Client UAT · tested 2026-12-05 · checklist …"); blank when the
 * comment was edited and it is gone.
 */
export function clientTestedOn(comment: string | null | undefined) {
  return /(?:^| · )tested (.+?)(?: · |$)/.exec(comment ?? "")?.[1] ?? "";
}
