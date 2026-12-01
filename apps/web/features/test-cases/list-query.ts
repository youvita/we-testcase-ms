/**
 * The test case list remembers its filters for the browser session: leaving
 * for a case and coming back by the breadcrumb, the sidebar or any other link
 * to the bare list reopens it as it was. The cookie's path is the list's own,
 * so each project keeps its own filters.
 */
export const LIST_QUERY_COOKIE = "tc-list-query";
