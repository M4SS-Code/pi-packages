/**
 * @m4ss/pi-staan-search
 *
 * Registers a `staan_search` tool powered by the Staan.ai Web Search for AI API.
 * Semantic enrichment and dork-style domain filtering (site:domain,
 * -domain.tld) on web results.
 * Requires STAAN_API_KEY environment variable.
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateHead } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  type StaanRequest,
  SUPPORTED_MARKETS,
  searchStaan,
} from "./staan-client";
import { extractDorks, sanitizeQuery, normalizeOffset } from "./query-parser";
import { compactText, stringEnum } from "./utils";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SearchDetails {
  query: string;
  market?: string;
  resultCount: number;
  offset?: number;
  searchId?: string;
  alteredQuery?: string;
  timeoutMs: number;
  outputTruncated: boolean;
  outputLines: number;
  truncatedBy?: string;
  resultsPath?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// One temp directory per session; files inside are keyed by tool call id so
// repeated searches don't leave a trail of single-use mkdtemp directories.
let sessionTmpDir: Promise<string> | undefined;

function getSessionTmpDir(): Promise<string> {
  sessionTmpDir ??= mkdtemp(join(tmpdir(), "staan-search-"));
  return sessionTmpDir;
}

function safeFileId(toolCallId: string): string {
  return toolCallId.replace(/[^\w.-]/g, "_");
}

/** Result text for a search that returned nothing, with concrete retries. */
export function emptyResultMessage(query: string): string {
  return `No results returned for ${JSON.stringify(query)}. Next step: retry once with broader terms — drop site:/-domain filters, shorten the query to its key nouns, or try another market.`;
}

// Semantic enrichment for web results. Fixed rather than exposed as
// parameters: models rarely tune these well, and every optional knob is one
// more thing a smaller model can fill in wrongly.
const ENRICHMENT_MIN_SCORE = 0.2;
const ENRICHMENT_MAX_SNIPPETS = 5;

// ---------------------------------------------------------------------------
// Tool parameters — StringEnum per pi docs for Google API compatibility
// ---------------------------------------------------------------------------

const SearchParams = Type.Object({
  query: Type.String({ description: "Search query" }),
  market: Type.Optional(
    stringEnum(SUPPORTED_MARKETS, {
      description:
        "Language/region of the results. Default: fr-fr (French results). Match the query's language, e.g. en-us for English queries.",
    }),
  ),
  offset: Type.Optional(
    Type.Number({
      description: "Pagination offset (0, 10, 20, or 30)",
    }),
  ),
});

type SearchParamsType = Static<typeof SearchParams>;

// ---------------------------------------------------------------------------
// Extension entry — tool registration
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "staan_search",
    label: "Staan Search for AI",
    description:
      "Search the web. Returns ranked results with semantic snippets. " +
      "For known URLs, use web_fetch directly.",
    promptSnippet: "European Search for AI with semantic enrichment",
    promptGuidelines: [
      "Narrow results with site:domain or -domain in the query, e.g. to an official docs site or registry.",
      "Treat snippets as pointers, not proof: verify claims against the enriched chunks or a web_fetch before relying on them.",
      "Use search to discover unknowns or disambiguate colliding names (e.g. bare package names).",
      "On no results, retry once with broader terms (drop site:/-domain filters, shorten the query, try another market) before concluding the page does not exist.",
    ],

    parameters: SearchParams,

    // ---------------------------------------------------------------------------
    // Execute
    // ---------------------------------------------------------------------------

    execute: async (toolCallId, params, signal, _onUpdate, _ctx) => {
      const { query, market = "fr-fr", offset } = params;

      const apiKey = process.env.STAAN_API_KEY;
      if (!apiKey) {
        throw new Error("STAAN_API_KEY is not set.");
      }

      const hygieneNotes: string[] = [];

      const dorks = extractDorks(query);
      // A dork-only query strips down to nothing — say so instead of letting
      // sanitizeQuery claim the (non-empty) query was empty.
      if (
        !dorks.query.trim() &&
        (dorks.includeDomains.length > 0 || dorks.excludeDomains.length > 0)
      ) {
        throw new Error(
          "Query contained only site:/-domain filters — add search terms alongside the filters.",
        );
      }
      const q = sanitizeQuery(dorks.query, hygieneNotes);

      let useInclude: string[] | undefined = dorks.includeDomains.length
        ? dorks.includeDomains
        : undefined;
      let useExclude: string[] | undefined = dorks.excludeDomains.length
        ? dorks.excludeDomains
        : undefined;
      if (useInclude && useExclude) {
        useExclude = undefined;
        hygieneNotes.push(
          "Both include and exclude domains in query; using include only",
        );
      }

      const snappedOffset = normalizeOffset(offset, hygieneNotes);

      // -- Build request --
      const request: StaanRequest = { q, market };
      if (snappedOffset !== undefined) request.offset = snappedOffset;
      request.extra_snippets = true;
      request.min_score = ENRICHMENT_MIN_SCORE;
      request.max_snippets = ENRICHMENT_MAX_SNIPPETS;
      if (useInclude) request.include_domains = useInclude;
      if (useExclude) request.exclude_domains = useExclude;

      const data = await searchStaan({ request, apiKey, signal });
      const results = data.web?.results ?? [];

      // -- Format results --
      const lines: string[] = [];
      for (const [i, r] of results.entries()) {
        lines.push(`${i + 1}. ${r.title}`);
        lines.push(`   ${r.url}`);
        if (r.snippet) lines.push(`   ${r.snippet}`);
        if (r.extra_snippets?.length) {
          lines.push(`   Enriched snippets (${r.extra_snippets.length}):`);
          for (const snippet of r.extra_snippets) {
            const score = Number.isFinite(snippet.score)
              ? ` [${snippet.score.toFixed(2)}]`
              : "";
            lines.push(`   -${score} ${snippet.chunk}`);
          }
        }
        if (r.published_date) lines.push(`   Published: ${r.published_date}`);
        lines.push("");
      }

      let content = lines.join("\n").trim();
      if (!content) {
        content = emptyResultMessage(q);
      }

      if (hygieneNotes.length) {
        content += `\n\nNotes:\n- ${hygieneNotes.join("\n- ")}`;
      }

      const headerLines = [`Query: ${query}`, `Results: ${results.length}`];
      if (request.offset !== undefined)
        headerLines.push(`Offset: ${request.offset}`);
      if (data.query?.altered_query)
        headerLines.push(`Altered query: ${data.query.altered_query}`);
      content = `${headerLines.join("\n")}\n\n${content}`;

      // -- Truncate and persist --
      const truncation = truncateHead(content);
      let note = `\n\n---\nOutput lines: ${content.split("\n").length}. Displayed lines: ${truncation.outputLines}. Truncated: ${truncation.truncated ? "yes" : "no"}.`;
      let resultsPath: string | undefined;
      if (truncation.truncated) {
        resultsPath = join(
          await getSessionTmpDir(),
          `results-${safeFileId(toolCallId)}.txt`,
        );
        await writeFile(resultsPath, content, "utf8");
        note += ` Full output: ${resultsPath}`;
      }

      const details: SearchDetails = {
        query: q,
        market,
        offset: request.offset,
        resultCount: results.length,
        searchId: data.search_id,
        alteredQuery: data.query?.altered_query,
        timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
        outputTruncated: truncation.truncated,
        outputLines: content.split("\n").length,
        truncatedBy: truncation.truncatedBy ?? undefined,
        resultsPath,
      };

      return {
        content: [{ type: "text", text: `${truncation.content}${note}` }],
        details,
      };
    },

    // ---------------------------------------------------------------------------
    // Render
    // ---------------------------------------------------------------------------

    renderCall(args: SearchParamsType, _theme, _context) {
      const marketLabel = ` [${args.market ?? "fr-fr"}]`;
      const text = `staan_search: "${args.query}"${marketLabel}`;
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded }, _theme, _context) {
      const content = result.content?.[0];
      if (!content || content.type !== "text") {
        return new Text("", 0, 0);
      }
      return new Text(
        expanded ? content.text : compactText(content.text),
        0,
        0,
      );
    },
  });
}
