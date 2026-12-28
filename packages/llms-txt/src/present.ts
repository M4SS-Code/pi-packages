/**
 * Presentation for llms_txt results: paginate the content and append notes
 * after truncation so they can never be cut off.
 *
 * Long files are paged line-by-line (see page.ts); each truncated result names
 * the offset that returns the next part, so a model without file access — such
 * as the search-delegator searcher — can read to the end with llms_txt alone.
 * The cache path is still included: the main model can read the cached file
 * whole instead of paging.
 */

import { formatSize } from "@earendil-works/pi-coding-agent";
import { MAX_CONTENT_BYTES } from "./utils";
import { type Page, paginate } from "./page";

export interface PresentedPage {
  /** The page content followed by the notes. */
  text: string;
  /** The page that was rendered. */
  page: Page;
}

export function presentPage(
  content: string,
  offset: number,
  downloadTruncated: boolean,
  cachePath: string,
): PresentedPage {
  const page = paginate(content, offset);
  const notes: string[] = [];

  let note = `---\nLines ${page.startLine}-${page.endLine} of ${page.totalLines}. Truncated: ${page.truncated ? "yes" : "no"}.`;
  if (page.nextOffset !== undefined) {
    note += ` Next part: llms_txt with offset=${page.nextOffset}.`;
  }
  if (page.truncated) {
    note += ` Full content cached at ${cachePath}`;
  }
  notes.push(note);

  if (downloadTruncated) {
    notes.push(
      `[Note: llms.txt exceeds the ${formatSize(MAX_CONTENT_BYTES)} download cap; the cached content is incomplete.]`,
    );
  }

  return { text: `${page.content}\n\n${notes.join("\n\n")}`, page };
}
