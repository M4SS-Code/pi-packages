/**
 * pi-search-delegator
 *
 * Removes the web tools (staan_search, web_fetch, llms_txt) from the main interactive
 * model and instructs it to delegate web work to a "searcher" subagent
 * (powered by pi-subagents). Keeps the orchestrator focused and keeps raw
 * search/fetch payloads out of its context.
 *
 * Activation is guarded by ctx.hasUI, so the headless searcher child — which
 * loads this same extension — is never stripped of its web tools.
 */

import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { type Config, loadConfig, saveConfigField } from "./config";
import { checkModel, describeProblem } from "./model-check";
import {
  searcherPath,
  syncSearcherTemplate,
  type SyncResult,
} from "./searcher-template";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Tools that must never be removed, or the orchestrator could not delegate. */
const FORCE_KEEP = new Set(["subagent"]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function computeActiveTools(pi: ExtensionAPI, blocked: string[]): string[] {
  const blockedSet = new Set(blocked);
  // Start from the tools that are active right now — starting from all
  // configured tools would resurrect anything the user or another extension
  // deliberately deactivated.
  const active = pi
    .getActiveTools()
    .filter((name) => FORCE_KEEP.has(name) || !blockedSet.has(name));
  // The delegation target must stay available even if something deactivated it
  for (const name of FORCE_KEEP) {
    if (
      !active.includes(name) &&
      pi.getAllTools().some((tool) => tool.name === name)
    ) {
      active.push(name);
    }
  }
  return active;
}

// ---------------------------------------------------------------------------
// Extension entry
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  let config: Config = loadConfig();
  let templateSync: SyncResult | undefined;

  /** Why `spec` would not work as the searcher model, if it would not. */
  const modelProblem = (ctx: ExtensionContext, spec = config.searcher_model) =>
    describeProblem(
      spec,
      checkModel(
        spec,
        ctx.modelRegistry.getAll(),
        ctx.modelRegistry.getAvailable(),
      ),
    );

  /** Save a new searcher model and rewrite searcher.md to use it. */
  const setSearcherModel = (ctx: ExtensionContext, spec: string) => {
    const problem = modelProblem(ctx, spec);
    if (problem) {
      ctx.ui.notify(`search-delegator: ${problem}; not saved`, "error");
      return;
    }
    try {
      config = saveConfigField("searcher_model", spec);
    } catch (err) {
      ctx.ui.notify(
        `search-delegator: could not save config: ${(err as Error).message}`,
        "error",
      );
      return;
    }
    templateSync = syncSearcherTemplate(config);
    const where =
      templateSync === "user-modified" || templateSync === "user-kept"
        ? ` (${searcherPath(config.searcher_subagent_name)} was edited by hand, so set its model: line yourself)`
        : "";
    ctx.ui.notify(
      `search-delegator: searcher model set to ${spec || "the main model's default"}${where}`,
      where ? "warning" : "info",
    );
  };

  /** Let the user pick from the models that have credentials. */
  const pickSearcherModel = async (ctx: ExtensionContext) => {
    const INHERIT = "(same as the main model)";
    const current = config.searcher_model.trim();
    const choices = [
      INHERIT,
      ...ctx.modelRegistry
        .getAvailable()
        .map((m) => `${m.provider}/${m.id}`)
        .sort(),
    ];
    const picked = await ctx.ui.select(
      `Searcher model (now: ${current || INHERIT})`,
      choices,
    );
    if (picked === undefined) return;
    setSearcherModel(ctx, picked === INHERIT ? "" : picked);
  };

  const applyBlocking = () =>
    pi.setActiveTools(computeActiveTools(pi, config.blocked_tools));

  const statusText = (ctx: ExtensionContext) => {
    const problem = modelProblem(ctx);
    return [
      `Blocked tools: ${config.blocked_tools.join(", ") || "(none)"}`,
      `Searcher subagent: ${config.searcher_subagent_name}`,
      `Searcher model: ${config.searcher_model.trim() || "(same as the main model)"}${problem ? ` (warning: ${problem})` : ""}`,
      `Searcher template: ${templateSync ?? "not synced"} (${searcherPath(config.searcher_subagent_name)})`,
    ].join("\n");
  };

  // ---------------------------------------------------------------------------
  // Session lifecycle
  // ---------------------------------------------------------------------------

  // Sync the searcher template, strip web tools, and inject guidance once at
  // session start. Never in headless children (the searcher), which run with
  // hasUI === false — running the sync there would race concurrent children.
  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.hasUI) return;

    // Without the subagent tool there is nothing to delegate to — blocking
    // the web tools would leave the session with no web capability at all.
    if (!pi.getAllTools().some((tool) => tool.name === "subagent")) {
      ctx.ui.notify(
        "search-delegator: no subagent tool found (is pi-subagents installed?) — leaving web tools unblocked",
        "warning",
      );
      return;
    }

    templateSync = syncSearcherTemplate(config);
    if (templateSync === "user-modified") {
      ctx.ui.notify(
        `search-delegator: ${searcherPath(config.searcher_subagent_name)} was edited by hand — leaving it as is`,
        "warning",
      );
    }

    const problem = modelProblem(ctx);
    if (problem) {
      ctx.ui.notify(
        `search-delegator: ${problem}. Run /search-delegator model to pick another.`,
        "warning",
      );
    }

    applyBlocking();
    pi.sendMessage({
      customType: "search-delegator-guidance",
      content: config.orchestrator_prompt,
      display: false,
    });
  });

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------

  pi.registerCommand("search-delegator", {
    description:
      "Show pi-search-delegator status, or `model [provider/id]` to set the searcher model",
    getArgumentCompletions: (prefix) =>
      ["status", "model"]
        .filter((sub) => sub.startsWith(prefix.trim()))
        .map((sub) => ({ value: sub, label: sub })),
    handler: async (args, ctx) => {
      const [sub = "status", ...rest] = args.trim().split(/\s+/);
      if (sub === "model") {
        const spec = rest.join(" ");
        if (spec) setSearcherModel(ctx, spec === "inherit" ? "" : spec);
        else if (ctx.hasUI) await pickSearcherModel(ctx);
        else
          ctx.ui.notify(
            "usage: /search-delegator model <provider/id|inherit>",
            "error",
          );
        return;
      }
      // Any other word is a typo; report it like the built-in commands do
      // instead of silently showing the status.
      if (sub && sub !== "status") {
        ctx.ui.notify(
          `search-delegator: unknown subcommand "${sub}"; usage: /search-delegator [status] or /search-delegator model [provider/id|inherit]`,
          "error",
        );
        return;
      }
      ctx.ui.notify(statusText(ctx), "info");
    },
  });
}
