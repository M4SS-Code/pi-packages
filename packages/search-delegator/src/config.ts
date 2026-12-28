/**
 * Config load/save for pi-search-delegator.
 *
 * Stored as JSON at <agentDir>/search-delegator.json. Missing fields fall back
 * to DEFAULT_CONFIG so the file can be partial.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { atomicFileWrite } from "./utils";

export interface Config {
  /** Tools to block on the main model. Defaults to search tools. */
  blocked_tools: string[];
  /** Name of the subagent the orchestrator must delegate to (matches the .md). */
  searcher_subagent_name: string;
  /** Model for the searcher agent (`provider/model`). Empty = inherit parent default. */
  searcher_model: string;
  /** Text sent to the orchestrator session at session start. */
  orchestrator_prompt: string;
}

const DEFAULT_ORCHESTRATOR_PROMPT = [
  "## Web Research",
  "",
  "Delegate web search, page fetches, and docs-site exploration to the searcher",
  "subagent:",
  "",
  '    subagent({ agent: "searcher", task: "<brief>" })',
  "",
  "Only fetch directly with `curl` (or equivalent tools, if available) when you",
  "already have a few URLs of clean text or data (`.md`, `.json`, raw files) and",
  "need their contents mostly verbatim, leaving nothing for the searcher to",
  "filter or distill.",
  "",
  "The searcher has not seen this conversation; the brief is all it knows. One",
  "brief, one question: if it needs a decision you have not made, or references",
  "this conversation, it is not ready to send. Write it to cover:",
  "",
  "- Goal: what to find, and the decision or task it feeds.",
  "- Known: facts, versions, and URLs already checked, so it skips them.",
  "- Constraints: how recent, which sources count and which to avoid, what is",
  "  out of scope.",
  "- Return: the specific facts needed, how much detail, and roughly how long",
  "  the answer should be.",
  "- Done when: a condition you can check from the report alone (pages found,",
  "  versions confirmed, question answered).",
  "",
  "The searcher answers in four sections: Answer, Evidence (claim, URL, quote),",
  "Gaps, and Obstacles. Evidence carries short verbatim quotes so you can check",
  "them. Do not build on a claim no quote supports; for a load-bearing",
  "conclusion, verify at least one quote yourself by fetching the URL.",
  "",
  "Split independent questions into separate searcher calls and issue them in",
  "parallel; keep closely related questions together in one task.",
].join("\n");

export const DEFAULT_CONFIG: Config = {
  blocked_tools: ["staan_search", "web_fetch", "llms_txt"],
  searcher_subagent_name: "searcher",
  searcher_model: "",
  orchestrator_prompt: DEFAULT_ORCHESTRATOR_PROMPT,
};

export function configPath(): string {
  return join(getAgentDir(), "search-delegator.json");
}

export function loadConfig(): Config {
  const path = configPath();
  if (!existsSync(path)) {
    return { ...DEFAULT_CONFIG };
  }
  try {
    return sanitizeConfig(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * Set one field in the config file, keeping everything else in it as written.
 * A file that does not parse is left alone (it may hold edits the user wants
 * back) and reported instead.
 */
export function saveConfigField<K extends keyof Config>(
  key: K,
  value: Config[K],
): Config {
  const path = configPath();
  let raw: Record<string, unknown> = {};
  if (existsSync(path)) {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new Error(`${path} is not a JSON object`);
    }
    raw = parsed as Record<string, unknown>;
  }
  raw[key] = value;
  atomicFileWrite(path, `${JSON.stringify(raw, null, 2)}\n`);
  return sanitizeConfig(raw);
}

/**
 * Field-by-field validation: a field of the wrong shape falls back to its
 * default instead of producing confusing failures downstream (a string
 * blocked_tools has no .join; a name with path separators would escape the
 * agents directory; a model with newlines would break the YAML frontmatter).
 */
function sanitizeConfig(raw: unknown): Config {
  const config = { ...DEFAULT_CONFIG };
  if (typeof raw !== "object" || raw === null) return config;
  const r = raw as Record<string, unknown>;
  if (
    Array.isArray(r.blocked_tools) &&
    r.blocked_tools.every((tool) => typeof tool === "string")
  ) {
    config.blocked_tools = r.blocked_tools as string[];
  }
  if (
    typeof r.searcher_subagent_name === "string" &&
    /^[\w-]+$/.test(r.searcher_subagent_name)
  ) {
    config.searcher_subagent_name = r.searcher_subagent_name;
  }
  if (
    typeof r.searcher_model === "string" &&
    !/[\r\n]/.test(r.searcher_model)
  ) {
    config.searcher_model = r.searcher_model;
  }
  if (typeof r.orchestrator_prompt === "string") {
    config.orchestrator_prompt = r.orchestrator_prompt;
  }
  return config;
}
