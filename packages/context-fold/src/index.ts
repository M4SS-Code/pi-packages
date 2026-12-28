/**
 * @m4ss/pi-context-fold
 *
 * Lets the model fold finished parts of the conversation into summaries and
 * restore them on demand. Folds are stored as Pi `context_edit` entries, so the
 * raw history, the TUI, and exports keep every original message, folds follow
 * branches, and they survive restarts. Pi's own compaction stays in place as
 * the safety net for real overflows.
 *
 * Per request:
 *  - `context` tags user/tool messages with stable refs ([m12]) and, past a
 *    usage threshold, appends a note listing foldable ranges.
 *  - `fold(from, to, summary)` validates a range and queues the edits.
 *  - `turn_end` writes the queued edits plus a state record to the session.
 */

import type {
  ExtensionAPI,
  ExtensionContext,
  SessionBoundaryDraft,
  Theme,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  type Config,
  DEFAULT_CONFIG,
  STATE_TYPE,
  type EditDraft,
  type FoldIndex,
  type StateRecord,
  appendNote,
  buildIndex,
  messageKey,
  parseRef,
  planFold,
  planNudge,
  planUnfold,
  resolveRange,
  tagMessage,
} from "./fold";

interface Pending {
  toolCallId: string;
  record: StateRecord;
  edits: EditDraft[];
}

function text(value: string) {
  return {
    content: [{ type: "text" as const, text: value }],
    details: undefined,
  };
}

/** Tool row header: the tool name, then what it acts on. */
function callLine(theme: Theme, name: string, target: string) {
  return (
    theme.fg("toolTitle", theme.bold(`${name} `)) + theme.fg("accent", target)
  );
}

/** Tool row result: the message the model got, red when it was refused. */
function renderOutcome(
  result: { content: Array<{ type: string; text?: string }> },
  theme: Theme,
  isError: boolean,
) {
  const first = result.content[0];
  const message = first?.type === "text" ? (first.text ?? "") : "";
  return new Text(theme.fg(isError ? "error" : "muted", message), 0, 0);
}

/**
 * Builds the extension with config overrides. Pi only ever loads the default
 * export below, with the defaults; this exists so the tests can run with
 * small thresholds.
 */
export function createContextFold(overrides: Partial<Config> = {}) {
  const config: Config = { ...DEFAULT_CONFIG, ...overrides };
  return (pi: ExtensionAPI) => register(pi, config);
}

export default createContextFold();

function register(pi: ExtensionAPI, config: Config) {
  // Folds decided during a turn; written as session entries at turn_end.
  let pending: Pending[] = [];
  const claimed = new Set<string>();
  // buildIndex re-estimates every visible message, and the context hook and
  // both tools call it on every request. Sessions are append-only, so the
  // same leaf at the same branch length is the same branch: an append, a
  // context edit, a compaction, or a fork changes the length or the leaf.
  // The win is bounded — the branch usually grows between requests — but a
  // batch of fold calls and a provider retry reuse the index.
  let cached: { key: string; index: FoldIndex } | undefined;
  const currentIndex = (ctx: ExtensionContext): FoldIndex => {
    const sm = ctx.sessionManager;
    const branch = sm.getBranch();
    const key = `${String(sm.getLeafId())}:${branch.length}`;
    if (cached?.key === key) return cached.index;
    const index = buildIndex(branch, sm.buildSessionProjection().entries);
    cached = { key, index };
    return index;
  };
  // `through` of a nudge sent with the current request. The nudge state lives
  // in the session alone, so it follows branches and survives restarts: this
  // becomes a nudge record at turn_end, and only when the request completed.
  // A failed or aborted request never showed the model the note, so the
  // retry must carry it again.
  let pendingNudge: number | undefined;

  const reset = () => {
    pending = [];
    claimed.clear();
    pendingNudge = undefined;
  };

  pi.on("context", async (event, ctx) => {
    const index = currentIndex(ctx);
    let messages = event.messages.map((m) => {
      const key = messageKey(m);
      const entryId = key ? index.keyToEntryId.get(key) : undefined;
      const entry = entryId ? index.byEntryId.get(entryId) : undefined;
      return entry ? tagMessage(m, entry.ref) : m;
    });

    // Each request decides afresh whether it carries the note.
    pendingNudge = undefined;
    const usage = ctx.getContextUsage();
    // Nudge past the percent threshold OR an absolute token cap (whichever
    // comes first), so large windows fold early.
    const overPercent =
      usage?.percent != null && usage.percent >= config.nudgePercent;
    const overTokens =
      usage?.tokens != null && usage.tokens >= config.nudgeAbsoluteTokens;
    const nudge =
      overPercent || overTokens ? planNudge(index, config) : undefined;
    if (nudge) {
      messages = appendNote(messages, nudge.text);
      pendingNudge = nudge.through;
    }
    return { messages };
  });

  pi.registerTool({
    name: "fold",
    label: "Fold",
    description:
      "Fold an inclusive range of earlier messages, using the [mN] tags on messages. " +
      "The range must start at a user message, which stays as it is; assistant replies after `to` are included up to the next tagged message. " +
      "Folds are transparent: user and assistant prose in the range stays verbatim, while tool calls, their results, and thinking are removed and only your summary describes them. " +
      "Later user messages stay too, so do not restate them in the summary. " +
      "Every tool call and its result must be both inside or both outside. The originals stay stored; unfold restores them.",
    promptSnippet: "Fold finished parts of the conversation into a summary",
    promptGuidelines: [
      "Use fold to collapse earlier messages the current step no longer needs (finished subtasks, exploration, verbose tool output whose result you have already used). Do not fold anything you still rely on.",
      "A fold keeps user and assistant prose verbatim and removes tool calls, results, and thinking. Write the summary about what was removed: which tools ran and why, key outputs, exact error messages, file paths with line numbers, and outcomes. Drop raw logs and repeated reads; for dead ends keep only the lesson. Record only what the folded messages show: no conclusions, plans or guesses they do not contain.",
      "Keep exact values as they appeared — versions, identifiers, quantities, command lines, error strings — not rounded or paraphrased: the summary is what later turns act on, and a drifted value is work lost silently.",
      "The [mN] tags are references for the fold tool only; never mention them to the user.",
      'If you need the exact content of a fold, call unfold with its id (for example "f3") instead of guessing.',
    ],
    parameters: Type.Object({
      from: Type.String({
        description: 'First message ref, e.g. "m12" (must be a user message)',
      }),
      to: Type.String({ description: 'Last message ref, e.g. "m30"' }),
      summary: Type.String({
        description:
          "Dense summary of what was removed (the tool activity); the prose of the range is kept, so do not restate it",
      }),
    }),
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      const from = parseRef(params.from);
      const to = parseRef(params.to);
      if (from === undefined || to === undefined) {
        throw new Error('from and to must be message refs like "m12".');
      }
      const index = currentIndex(ctx);
      const range = resolveRange(index, from, to, config, claimed);
      if (typeof range === "string") throw new Error(range);

      const pendingFolds = pending.filter(
        (p) => p.record.kind === "fold",
      ).length;
      const plan = planFold(
        { ...index, foldCount: index.foldCount + pendingFolds },
        range,
        params.summary,
      );
      if (typeof plan === "string") throw new Error(plan);

      pending.push({ toolCallId, record: plan.record, edits: plan.edits });
      for (const id of plan.record.entryIds) claimed.add(id);
      return text(
        `Queued fold ${plan.record.id} of m${plan.record.from} to m${plan.record.through} (from ~${plan.record.originalTokens} to ~${plan.record.summaryTokens} tokens). It applies from the next request.`,
      );
    },
    // Used by the TUI and the HTML export, which both show the original call
    // with its full summary.
    renderCall(args, theme) {
      const range = `${args.from ?? "?"} to ${args.to ?? "?"}`;
      let line = callLine(theme, "fold", range);
      if (args.summary) line += `\n${theme.fg("dim", args.summary)}`;
      return new Text(line, 0, 0);
    },
    renderResult(result, _options, theme, context) {
      return renderOutcome(result, theme, context.isError);
    },
  });

  pi.registerTool({
    name: "unfold",
    label: "Unfold",
    description:
      'Restore the original messages of a fold, given its id (e.g. "f3"). Nested folds must be restored outermost first.',
    promptSnippet: "Restore the original messages of a fold",
    parameters: Type.Object({
      id: Type.String({ description: 'Fold id, e.g. "f3"' }),
    }),
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      const plan = planUnfold(currentIndex(ctx), params.id, claimed);
      if (typeof plan === "string") throw new Error(plan);
      pending.push({ toolCallId, record: plan.record, edits: plan.edits });
      for (const id of plan.fold.entryIds) claimed.add(id);
      return text(
        `Queued the restore of ${plan.fold.id} (m${plan.fold.from} to m${plan.fold.through}, ~${plan.fold.originalTokens} tokens); the original messages are back from the next request.`,
      );
    },
    renderCall(args, theme) {
      return new Text(callLine(theme, "unfold", args.id ?? "?"), 0, 0);
    },
    renderResult(result, _options, theme, context) {
      return renderOutcome(result, theme, context.isError);
    },
  });

  pi.on("turn_end", async (event) => {
    if (pending.length === 0 && pendingNudge === undefined) return undefined;
    const drafts: SessionBoundaryDraft[] = [];
    for (const p of pending) {
      for (const edit of p.edits) {
        drafts.push({
          type: "context_edit",
          targetId: edit.targetId,
          replacement: edit.replacement,
        });
      }
      drafts.push({ type: "custom", customType: STATE_TYPE, data: p.record });
    }
    if (pendingNudge !== undefined && event.outcome === "completed") {
      drafts.push({
        type: "custom",
        customType: STATE_TYPE,
        data: { kind: "nudge", through: pendingNudge },
      });
    }
    pendingNudge = undefined;
    if (drafts.length === 0) return undefined;

    // The summary already lives in the fold; drop the copy in the call arguments.
    const folds = new Map(
      pending.flatMap((p) =>
        p.record.kind === "fold" ? [[p.toolCallId, p.record.id] as const] : [],
      ),
    );
    const message = event.message;
    if (folds.size > 0 && message.role === "assistant") {
      let changed = false;
      const content = message.content.map((block) => {
        const foldId =
          block.type === "toolCall" ? folds.get(block.id) : undefined;
        if (block.type !== "toolCall" || !foldId) return block;
        changed = true;
        return {
          ...block,
          arguments: {
            ...block.arguments,
            summary: `(stored in fold ${foldId})`,
          },
        };
      });
      if (changed) {
        drafts.push({
          type: "context_edit",
          targetId: event.messageEntryId,
          replacement: { content },
        });
      }
    }

    reset();
    return { entries: [...event.entries, ...drafts] };
  });

  pi.on("agent_end", async () => reset());
  pi.on("session_shutdown", async () => reset());
}
