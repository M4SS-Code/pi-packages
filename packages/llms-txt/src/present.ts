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

// Order: link text, target, and anything between target and the closing
// paren (a title, usually). Targets with spaces use <...> forms and are
// rare in llms.txt files; only space-free targets are touched.
const LINK_RE = /(\[[^\]]*\])\(([^)\s]+)([^)]*)\)/g;

function resolveTarget(target: string, base: string): string {
  // Absolute targets, other schemes (mailto:, tel:), and pure fragments
  // resolve to themselves already.
  if (/^([a-zA-Z][a-zA-Z0-9+.-]*:|#)/.test(target)) return target;
  try {
    return new URL(target, base).toString();
  } catch {
    return target;
  }
}

/**
 * Rewrite relative links to absolute ones so the model can fetch them as
 * they stand, without re-deriving the file's base itself.
 *
 * The llms.txt v2.1 spec lets a file declare its own base with a standalone
 * `Base URL: <url>` line in the top section — a missing trailing `/` is
 * appended — and otherwise resolves relative links against the URL the
 * file was fetched from. Links inside fenced code blocks keep their exact
 * spelling, and an invalid declaration leaves the default base in place.
 */
export function resolveLinks(content: string, fileUrl: string): string {
  let base = fileUrl;
  let inFence = false;
  let inPreamble = true;
  return content
    .split("\n")
    .map((line) => {
      if (/^\s{0,3}(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      if (inPreamble) {
        if (/^##\s/.test(line)) {
          inPreamble = false;
        } else {
          const declared = /^Base URL:\s*(\S+)\s*$/.exec(line);
          if (declared?.[1]) {
            try {
              base = new URL(declared[1]).toString();
              if (!base.endsWith("/")) base += "/";
            } catch {
              /* invalid declaration — keep the default base */
            }
          }
        }
      }
      return line.replace(
        LINK_RE,
        (_match, text: string, target: string, rest: string) =>
          `${text}(${resolveTarget(target, base)}${rest})`,
      );
    })
    .join("\n");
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
