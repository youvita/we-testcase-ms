/**
 * A development request (DR) from WE-ADP Builder. It comes as Markdown in two
 * shapes: "DR-261222-001.md", whose front matter has its id and title, and
 * the "dev-request.md" of its bundle, whose first heading has both.
 *
 * It describes one change, not a product: that is what sets it apart from an
 * FRD here (see the Requirements page's Documents).
 */

const ID = /DR-\d{6}-\d+/;

/** How much of a document says whether it is one. */
export const DEV_REQUEST_HEAD_CHARS = 1500;

export type DevRequest = { id: string; title: string };

/** Its number and title, or null when the text is not a development request. */
export function readDevRequest(content: string): DevRequest | null {
  const head = content.slice(0, DEV_REQUEST_HEAD_CHARS).replace(/\r\n?/g, "\n").trimStart();
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(head);
  if (front) {
    const id = new RegExp(`^id:\\s*["']?(${ID.source})\\b`, "m").exec(front[1]!)?.[1];
    if (!id) return null;
    const title = /^title:\s*(.+)$/m.exec(front[1]!)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2") ?? "";
    return { id, title };
  }
  const heading = new RegExp(`^#\\s*(${ID.source})\\b[ \\t:—-]*(.*)`).exec(head);
  return heading ? { id: heading[1]!, title: heading[2]!.trim() } : null;
}

/** What a document made from it is called when the uploader gave no title. */
export function devRequestTitle(request: DevRequest): string {
  return `${request.id} ${request.title}`.trim().slice(0, 200);
}

/** A file name that says it is one, before its text is read. */
export function isDevRequestName(fileName: string | null | undefined): boolean {
  return /^(DR-\d{6}-\d+|dev-request)\b.*\.(md|markdown)$/i.test(fileName ?? "");
}
