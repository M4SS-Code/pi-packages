/**
 * Pure folding logic: message refs, range validation, edit planning, and nudge
 * candidates. Nothing here talks to Pi at runtime; index.ts feeds it the
 * session branch and projection and turns its plans into session entries.
 */

import type {
  ContextEditEntry,
  ProjectedSessionEntry,
  SessionEntry,
  SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";

export type AgentMessage = SessionMessageEntry["message"];
export type Replacement = ContextEditEntry["replacement"];

/** customType of the state entries this extension writes. */
export const STATE_TYPE = "context-fold";

export interface Config {
  /** Newest visible messages that can never be folded. */
  recentKeep: number;
  /** Context usage (percent of window) at which the nudge may appear. */
  nudgePercent: number;
  /** Foldable volume (estimated tokens) needed before the nudge appears. */
  nudgeMinTokens: number;
  /** Candidate ranges listed in the nudge. */
  nudgeMaxCandidates: number;
  /** Absolute context tokens at which the nudge appears even below nudgePercent — folds early on large windows. */
  nudgeAbsoluteTokens: number;
}

export const DEFAULT_CONFIG: Config = {
  recentKeep: 8,
  nudgePercent: 50,
  nudgeMinTokens: 20_000,
  nudgeMaxCandidates: 6,
  nudgeAbsoluteTokens: 400_000,
};

type Role = "user" | "assistant" | "toolResult" | "custom";
type Content = Exclude<Replacement, null>["content"];

/** One editable entry of the active branch, in branch order. */
export interface RefEntry {
  ref: number;
  entryId: string;
  role: Role;
  /** Content as written, before any context edit, as Pi projects it. */
  rawContent: Content;
}

/** One entry that currently contributes to model context, in context order. */
export interface VisibleEntry extends RefEntry {
  messages: AgentMessage[];
  tokens: number;
}

export interface FoldRecord {
  kind: "fold";
  id: string;
  from: number;
  /** The last message ref the fold covers; trailing assistant replies can push it past the requested end. */
  through: number;
  /** Entries the fold edits: omitted results, replaced replies, and the summary carrier. */
  entryIds: string[];
  /** The assistant entry whose content was replaced by the summary. */
  summaryId: string;
  /** Each entry's prior context edit, or "none" if it had none. */
  prev: Record<string, Replacement | "none">;
  originalTokens: number;
  summaryTokens: number;
}

export interface UnfoldRecord {
  kind: "unfold";
  id: string;
}

export interface NudgeRecord {
  kind: "nudge";
  /**
   * The last message ref the nudge's ranges reached. Only foldable content
   * past it counts toward the next nudge.
   */
  through: number;
}

export type StateRecord = FoldRecord | UnfoldRecord | NudgeRecord;

export interface EditDraft {
  targetId: string;
  replacement: Replacement;
}

export interface FoldIndex {
  /** Editable entries on the branch, keyed by entry id. */
  byEntryId: Map<string, RefEntry>;
  byRef: Map<number, RefEntry>;
  /** Editable entries currently in context, in context order. */
  visible: VisibleEntry[];
  /** Latest context edit per entry id on this branch. */
  edits: Map<string, Replacement>;
  /** Folds on this branch that are still applied. */
  activeFolds: Map<string, FoldRecord>;
  /** Count of fold records ever written on this branch (for ids). */
  foldCount: number;
  /** `through` of the newest nudge record on this branch, 0 if none. */
  nudgeThrough: number;
  /** Context message key -> entry id, for tagging messages. */
  keyToEntryId: Map<string, string>;
  /** Every entry id the projection still carries, fold-hidden entries included. */
  projectedIds: Set<string>;
  /** Ids of the tool calls the model sees. */
  callIds: Set<string>;
  /** Ids of the tool calls whose results the model sees. */
  resultIds: Set<string>;
}

// The model sees refs as "[m12]" tags, so it may pass them that way.
const REF_RE = /^\[?m(\d+)\]?$/;
const FOLD_RE = /^f(\d+)$/;

export function parseRef(value: string): number | undefined {
  const m = REF_RE.exec(value.trim());
  return m ? Number(m[1]) : undefined;
}

export function isFoldId(value: string): boolean {
  return FOLD_RE.test(value.trim());
}

/**
 * Session files are parsed without validation, so an old, forked or
 * hand-edited one can hold a message with null or missing content. Pi
 * projects that as empty, and so must unfold: it writes the content back as a
 * context edit, and Pi rejects an edit without string or array content.
 */
function contentOf(value: unknown): Content {
  return typeof value === "string" || Array.isArray(value)
    ? (value as Content)
    : [];
}

function editable(entry: SessionEntry): RefEntry | undefined {
  if (entry.type === "custom_message") {
    return {
      ref: 0,
      entryId: entry.id,
      role: "custom",
      rawContent: contentOf(entry.content),
    };
  }
  if (entry.type !== "message") return undefined;
  const m = entry.message;
  if (m.role === "user" || m.role === "assistant" || m.role === "toolResult") {
    return {
      ref: 0,
      entryId: entry.id,
      role: m.role,
      rawContent: contentOf(m.content),
    };
  }
  return undefined;
}

/**
 * pi-ai drops errored and aborted assistant messages from every request
 * (transformMessages), so the model never sees them or their tool calls.
 */
function reachesModel(m: AgentMessage): boolean {
  return !(
    m.role === "assistant" &&
    (m.stopReason === "error" || m.stopReason === "aborted")
  );
}

/** Stable key shared by a session entry's message and its clone in the context hook. */
export function messageKey(m: AgentMessage): string | undefined {
  const any = m as {
    role?: unknown;
    timestamp?: unknown;
    toolCallId?: unknown;
  };
  if (typeof any.role !== "string" || typeof any.timestamp !== "number") {
    return undefined;
  }
  const callId = typeof any.toolCallId === "string" ? any.toolCallId : "";
  return `${any.role}|${any.timestamp}|${callId}`;
}

export function estimateTokens(messages: AgentMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    const content = (m as { content?: unknown }).content;
    if (typeof content === "string") {
      chars += content.length;
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content as Array<Record<string, unknown>>) {
      if (block.type === "text" && typeof block.text === "string") {
        chars += block.text.length;
      } else if (
        block.type === "thinking" &&
        typeof block.thinking === "string"
      ) {
        chars += block.thinking.length;
      } else if (block.type === "toolCall") {
        chars += JSON.stringify(block.arguments ?? {}).length;
      } else if (block.type === "image") {
        // ~1000 tokens for an image at the chars/4 rate the function
        // ends with: 4000 chars. A ~1024x1024 image costs ~652 on
        // DeepSeek V4.1 Flash, ~1026 on Qwen4 35B A3B, ~1369 on
        // GLM-5.3-Flash; Pi's compaction estimate uses 4800.
        chars += 4000;
      }
    }
  }
  return Math.ceil(chars / 4);
}

function isStateRecord(data: unknown): data is StateRecord {
  if (!data || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  // Nudge records carry no id; nothing references them.
  if (d.kind === "nudge") return typeof d.through === "number";
  return (d.kind === "fold" || d.kind === "unfold") && typeof d.id === "string";
}

/** A stored prior edit: "none", an omission, or replacement content. */
function isPrevEdit(value: unknown): boolean {
  if (value === "none" || value === null) return true;
  if (typeof value !== "object") return false;
  const content = (value as { content?: unknown }).content;
  return typeof content === "string" || Array.isArray(content);
}

/**
 * Session files are parsed without validation, so a hand-edited or corrupted
 * record must not reach unfold as a crash. A fold is only actionable
 * when every field planUnfold and the tool results read is present.
 */
function isFoldRecord(data: unknown): data is FoldRecord {
  if (!isStateRecord(data) || data.kind !== "fold") return false;
  const d = data as unknown as Record<string, unknown>;
  return (
    typeof d.from === "number" &&
    typeof d.through === "number" &&
    Array.isArray(d.entryIds) &&
    d.entryIds.length > 0 &&
    d.entryIds.every((id) => typeof id === "string") &&
    typeof d.summaryId === "string" &&
    typeof d.prev === "object" &&
    d.prev !== null &&
    !Array.isArray(d.prev) &&
    Object.values(d.prev).every(isPrevEdit) &&
    typeof d.originalTokens === "number" &&
    typeof d.summaryTokens === "number"
  );
}

export function buildIndex(
  branch: SessionEntry[],
  projection: ProjectedSessionEntry[],
): FoldIndex {
  const byEntryId = new Map<string, RefEntry>();
  const byRef = new Map<number, RefEntry>();
  const edits = new Map<string, Replacement>();
  const activeFolds = new Map<string, FoldRecord>();
  let foldCount = 0;
  let nudgeThrough = 0;
  let ref = 0;

  for (const entry of branch) {
    const e = editable(entry);
    if (e) {
      e.ref = ++ref;
      byEntryId.set(e.entryId, e);
      byRef.set(e.ref, e);
    } else if (entry.type === "context_edit") {
      edits.set(entry.targetId, entry.replacement);
    } else if (
      entry.type === "custom" &&
      entry.customType === STATE_TYPE &&
      isStateRecord(entry.data)
    ) {
      if (entry.data.kind === "fold") {
        // A malformed record still reserves its id; only a well-formed one
        // can be unfolded.
        foldCount++;
        if (isFoldRecord(entry.data)) {
          activeFolds.set(entry.data.id, entry.data);
        }
      } else if (entry.data.kind === "unfold") {
        activeFolds.delete(entry.data.id);
      } else {
        // Records arrive in branch order; the newest nudge wins.
        nudgeThrough = entry.data.through;
      }
    }
  }

  const projectedIds = new Set<string>();
  for (const p of projection) projectedIds.add(p.sourceEntry.id);

  const visible: VisibleEntry[] = [];
  const keyToEntryId = new Map<string, string>();
  // messageKey is role|timestamp|toolCallId; two messages sharing role and
  // millisecond collide. Drop colliding keys instead of letting the last one
  // win, so those messages stay untagged rather than pointing the fold tool at
  // the wrong entry.
  const ambiguous = new Set<string>();
  const callIds = new Set<string>();
  const resultIds = new Set<string>();
  for (const p of projection) {
    const e = byEntryId.get(p.sourceEntry.id);
    if (!e || p.messages.length === 0) continue;
    const v: VisibleEntry = {
      ...e,
      messages: p.messages,
      // A message pi-ai drops costs nothing, so folding it saves nothing.
      tokens: estimateTokens(p.messages.filter(reachesModel)),
    };
    visible.push(v);
    for (const id of toolCallIds(v)) callIds.add(id);
    for (const id of toolResultIds(v)) resultIds.add(id);
    for (const m of p.messages) {
      const key = messageKey(m);
      if (!key || ambiguous.has(key)) continue;
      const existing = keyToEntryId.get(key);
      if (existing === undefined) keyToEntryId.set(key, e.entryId);
      else if (existing !== e.entryId) {
        ambiguous.add(key);
        keyToEntryId.delete(key);
      }
    }
  }

  return {
    byEntryId,
    byRef,
    visible,
    edits,
    activeFolds,
    foldCount,
    nudgeThrough,
    keyToEntryId,
    projectedIds,
    callIds,
    resultIds,
  };
}

/**
 * Index of the first visible entry no fold may reach. The latest user request
 * opens the work still in progress, so it and everything after it stay, and
 * so do the recentKeep newest entries. A fold keeps its first message, so
 * protecting earlier messages, the opening one included, is not needed.
 */
function protectedFrom(index: FoldIndex, config: Config): number {
  const { visible } = index;
  let from = visible.length;
  for (let i = visible.length - 1; i >= 0; i--) {
    if (visible[i]!.role === "user") {
      from = i;
      break;
    }
  }
  if (config.recentKeep > 0) {
    from = Math.min(from, Math.max(0, visible.length - config.recentKeep));
  }
  return from;
}

function toolCallIds(v: VisibleEntry): string[] {
  const ids: string[] = [];
  for (const m of v.messages) {
    if (m.role !== "assistant" || !reachesModel(m)) continue;
    for (const block of m.content) {
      if (block.type === "toolCall") ids.push(block.id);
    }
  }
  return ids;
}

function toolResultIds(v: VisibleEntry): string[] {
  return v.messages.flatMap((m) =>
    m.role === "toolResult" ? [m.toolCallId] : [],
  );
}

export interface ResolvedRange {
  /** The whole range; its first message stays visible, unchanged. */
  entries: VisibleEntry[];
  /** The first assistant reply after the first message; it holds the summary. */
  summaryEntry: VisibleEntry;
  from: number;
  /** The ref of the range's last message, past `to` when trailing replies join it. */
  through: number;
  /** Pre-fold tokens of the entries after the first (kept prose included). */
  tokens: number;
}

/**
 * Resolve an inclusive ref range to visible entries. Assistant messages that
 * follow `to` (which carry no tag) are included up to the next tagged
 * message; `through` is the ref of the range's last message once they join.
 * Returns an error string the model can act on when the range can't be folded.
 */
export function resolveRange(
  index: FoldIndex,
  fromRef: number,
  toRef: number,
  config: Config,
  claimed: ReadonlySet<string> = new Set(),
): ResolvedRange | string {
  const { visible } = index;
  const start = visible.findIndex((v) => v.ref === fromRef);
  const endTagged = visible.findIndex((v) => v.ref === toRef);
  if (start < 0) return `m${fromRef} is not in the current context.`;
  if (endTagged < 0) return `m${toRef} is not in the current context.`;
  if (endTagged < start) return `m${toRef} comes before m${fromRef}.`;

  let end = endTagged;
  while (visible[end + 1]?.role === "assistant") end++;
  const entries = visible.slice(start, end + 1);

  const head = entries[0]!;
  if (head.role !== "user" && head.role !== "custom") {
    return `A fold must start at a user message; m${fromRef} is a ${head.role} message.`;
  }
  if (entries.length < 2) return "A fold must cover at least two messages.";

  const limit = protectedFrom(index, config);
  if (end >= limit) {
    return `The range reaches protected messages: nothing from ${describe(visible, limit)} on can be folded (the latest request, everything after it, and the ${config.recentKeep} most recent messages).`;
  }
  const overlap = entries.filter((e) => claimed.has(e.entryId));
  if (overlap.length > 0) {
    return "The range overlaps another fold or unfold call in this turn.";
  }

  // Folds must not overlap: a range over entries an active fold already hides
  // has nothing to gain (they are invisible), and unfolding two folds that
  // share entries in the wrong order would restore stale states. This also
  // keeps a fold from absorbing an earlier fold's summary — never re-fold a
  // fold: each summary describes original content only.
  const overlapping = [...index.activeFolds.values()].find((f) =>
    f.entryIds.some((id) => entries.some((e) => e.entryId === id)),
  );
  if (overlapping) {
    return `The range overlaps fold ${overlapping.id} (m${overlapping.from} to m${overlapping.through}); unfold it first or fold a range that leaves it out.`;
  }

  // Only a pair the model sees can be split. A call left without a result,
  // because the run was aborted or Pi was closed while it ran, has nothing to
  // split from.
  const calls = new Set(entries.flatMap(toolCallIds));
  const results = new Set(entries.flatMap(toolResultIds));
  const split =
    [...calls].some((id) => !results.has(id) && index.resultIds.has(id)) ||
    [...results].some((id) => !calls.has(id) && index.callIds.has(id));
  if (split) {
    return "The range splits a tool call from its result; extend it so every tool call and its result are both inside or both outside.";
  }

  // The summary is the model's own writing, so it goes in an assistant
  // message; the user message that opens the range stays verbatim. A reply
  // that errored or was aborted never reaches the model, and neither would a
  // summary in it.
  const summaryEntry = entries.find(
    (e) => e.role === "assistant" && e.messages.every(reachesModel),
  );
  if (!summaryEntry) {
    return "A fold must contain at least one assistant reply that did not fail or get aborted.";
  }

  const tokens = sumTokens(entries.slice(1));
  return {
    entries,
    summaryEntry,
    from: fromRef,
    through: visible[end]!.ref,
    tokens,
  };
}

function sumTokens(entries: VisibleEntry[]): number {
  return entries.reduce((sum, e) => sum + e.tokens, 0);
}

/** Name a visible entry the way the model can refer to it. */
function describe(visible: VisibleEntry[], i: number): string {
  const v = visible[i]!;
  if (v.role !== "assistant") return `m${v.ref}`;
  for (let j = i - 1; j >= 0; j--) {
    const prev = visible[j]!;
    if (prev.role !== "assistant")
      return `the assistant reply after m${prev.ref}`;
  }
  return "the first assistant reply";
}

export function foldHeader(
  id: string,
  range: ResolvedRange,
  savedTokens: number,
): string {
  return `[fold ${id}: m${range.from} to m${range.through} — tool calls, their results, and thinking removed (~${formatK(savedTokens)} tokens); the prose below stays verbatim. unfold("${id}") restores the originals.]`;
}

/** ~1234 → "1.2K", ~980 → "980". */
function formatK(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 100) / 10}K` : String(tokens);
}

/** The visible text of an entry's messages: text blocks joined with blank lines. */
function visibleText(messages: AgentMessage[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const block of m.content) {
      if (block.type === "text") parts.push(block.text);
    }
  }
  return parts.join("\n\n");
}

/** True when the reply carries thinking or tool calls — the parts folds remove. */
function hasToolActivity(messages: AgentMessage[]): boolean {
  return messages.some(
    (m) =>
      m.role === "assistant" &&
      m.content.some((b) => b.type === "toolCall" || b.type === "thinking"),
  );
}

function toolNames(messages: AgentMessage[]): string[] {
  const names: string[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const block of m.content) {
      if (block.type === "toolCall") names.push(block.name);
    }
  }
  return names;
}

/**
 * Tokens a fold would remove from these entries: all of a tool result, and
 * everything but the prose of an assistant reply. User and custom messages
 * stay verbatim, so they contribute nothing.
 */
export function removableTokens(entries: VisibleEntry[]): number {
  let sum = 0;
  for (const e of entries) {
    if (e.role === "toolResult") {
      sum += e.tokens;
      continue;
    }
    if (e.role !== "assistant") continue;
    const text = visibleText(e.messages);
    sum += Math.max(0, e.tokens - Math.ceil(text.length / 4));
  }
  return sum;
}

interface FoldDecision {
  entry: VisibleEntry;
  edit: EditDraft | undefined;
  /** What the entry costs after the fold (itself when kept, else the replacement). */
  postTokens: number;
}

function foldDecisions(
  range: ResolvedRange,
  id: string,
): {
  decisions: FoldDecision[];
  carrierText: string | undefined;
  postWithoutCarrier: number;
} {
  const decisions: FoldDecision[] = [];
  let carrierText: string | undefined;

  for (const e of range.entries.slice(1)) {
    if (e.role === "user" || e.role === "custom") {
      // Prose and the user's own words are the most damaging thing a
      // summarizing fold can lose (transparent-compact, arXiv 2610.20116:
      // 7-16pp fewer confident errors with prose kept verbatim) — keep them.
      decisions.push({ entry: e, edit: undefined, postTokens: e.tokens });
      continue;
    }
    if (e.role === "toolResult") {
      // Tool output is the bulk of a turn and the safest thing to drop;
      // its call is dropped with it, so no dangling references remain.
      decisions.push({
        entry: e,
        edit: { targetId: e.entryId, replacement: null },
        postTokens: 0,
      });
      continue;
    }
    // Assistant reply.
    if (e === range.summaryEntry) {
      carrierText = visibleText(e.messages);
      continue; // decided below, once the savings are known
    }
    // pi-ai drops errored and aborted assistant replies from every request,
    // so they neither cost tokens nor need an edit.
    if (!e.messages.some(reachesModel)) {
      decisions.push({ entry: e, edit: undefined, postTokens: 0 });
      continue;
    }
    const body = visibleText(e.messages);
    if (body && !hasToolActivity(e.messages)) {
      decisions.push({ entry: e, edit: undefined, postTokens: e.tokens });
      continue;
    }
    const replacement = body || placeholderText(id, e.messages);
    decisions.push({
      entry: e,
      edit: { targetId: e.entryId, replacement: { content: replacement } },
      postTokens: Math.ceil(replacement.length / 4),
    });
  }

  const postWithoutCarrier = decisions.reduce(
    (sum, d) => sum + d.postTokens,
    0,
  );
  return { decisions, carrierText, postWithoutCarrier };
}

function carrierBaseText(
  summary: string,
  carrierText: string | undefined,
): string {
  return `${summary}${
    carrierText
      ? `\n\n--- Retained verbatim from the reply that carried this summary ---\n${carrierText}`
      : ""
  }`;
}

/**
 * Minimum net savings of a fold (assuming an empty summary): used by the
 * nudge to exclude ranges planFold would refuse once overhead is priced.
 */
function estimatedNetSavings(index: FoldIndex, range: ResolvedRange): number {
  const id = `f${index.foldCount + 1}`;
  const { carrierText, postWithoutCarrier } = foldDecisions(range, id);
  const carrierBase = carrierBaseText("", carrierText);
  return (
    range.tokens - postWithoutCarrier - Math.ceil(carrierBase.length / 4) - 80
  );
}

export function planFold(
  index: FoldIndex,
  range: ResolvedRange,
  summary: string,
): { record: FoldRecord; edits: EditDraft[] } | string {
  const text = summary.trim();
  if (!text) return "The summary is empty.";
  const id = `f${index.foldCount + 1}`;

  // Transparent folds: prose stays verbatim, tool activity goes. Decide per
  // folded entry from what the model currently sees, then price the whole
  // plan — the header quotes the savings, so they must be known first.
  const { decisions, carrierText, postWithoutCarrier } = foldDecisions(
    range,
    id,
  );
  // The carrier's replacement is the summary, the retained reply text, and a
  // fixed-format header. The header quotes the savings, so its exact size
  // depends on them; ~80 tokens bounds it and keeps the accounting honest
  // without a circular dependency.
  const carrierBase = carrierBaseText(text, carrierText);
  const savedTokens =
    range.tokens - postWithoutCarrier - Math.ceil(carrierBase.length / 4) - 80;
  if (savedTokens <= 0) {
    const removable = removableTokens(range.entries.slice(1));
    return `Folding this range would save nothing: prose stays verbatim and the removable tool activity here is only ~${removable} tokens. Fold a larger range.`;
  }

  // The summary rides in an assistant reply. Its own text is retained inside
  // the replacement, verbatim, so carrying the summary loses nothing.
  const content = `${foldHeader(id, range, savedTokens)}\n\n${carrierBase}`;

  const edits: EditDraft[] = [];
  const prev: FoldRecord["prev"] = {};
  for (const d of decisions) {
    if (!d.edit) continue;
    edits.push(d.edit);
    prev[d.entry.entryId] = index.edits.has(d.entry.entryId)
      ? index.edits.get(d.entry.entryId)!
      : "none";
  }
  edits.push({
    targetId: range.summaryEntry.entryId,
    replacement: { content },
  });
  prev[range.summaryEntry.entryId] = index.edits.has(range.summaryEntry.entryId)
    ? index.edits.get(range.summaryEntry.entryId)!
    : "none";
  const record: FoldRecord = {
    kind: "fold",
    id,
    from: range.from,
    through: range.through,
    entryIds: edits.map((e) => e.targetId),
    summaryId: range.summaryEntry.entryId,
    prev,
    originalTokens: range.tokens,
    summaryTokens: postWithoutCarrier + Math.ceil(content.length / 4),
  };
  return { record, edits };
}

function placeholderText(id: string, messages: AgentMessage[]): string {
  const names = toolNames(messages);
  const what = names.length
    ? `ran ${names.join(", ")} — output removed`
    : "content removed";
  return `[fold ${id}: ${what}; unfold("${id}") to restore]`;
}

export function planUnfold(
  index: FoldIndex,
  id: string,
  claimed: ReadonlySet<string> = new Set(),
): { record: UnfoldRecord; edits: EditDraft[]; fold: FoldRecord } | string {
  if (!isFoldId(id)) return `The id must be a fold id like "f3".`;
  const fold = index.activeFolds.get(id.trim());
  if (!fold) return `No active fold named "${id}".`;
  // activeFolds is in creation order; only a later fold can contain this one.
  let later = false;
  for (const other of index.activeFolds.values()) {
    if (other.id === fold.id) {
      later = true;
      continue;
    }
    if (later && other.entryIds.includes(fold.summaryId)) {
      return `${fold.id} is inside ${other.id}; unfold ${other.id} first.`;
    }
  }
  // A fold's hidden entries keep a projection entry with empty messages;
  // compaction drops the entry from the projection altogether. Refuse when
  // any folded message can no longer reach the model, or the restore would
  // silently come back incomplete.
  const dropped = fold.entryIds.filter(
    (entryId) => !index.projectedIds.has(entryId),
  );
  if (dropped.length > 0) {
    return `${fold.id} cannot be restored: some of its messages are no longer in context (Pi's compaction most likely summarized them).`;
  }
  if (fold.entryIds.some((e) => claimed.has(e))) {
    return "This fold overlaps another fold or unfold call in this turn.";
  }
  const edits: EditDraft[] = [];
  for (const entryId of fold.entryIds) {
    const prev = fold.prev[entryId];
    if (prev !== undefined && prev !== "none") {
      edits.push({ targetId: entryId, replacement: prev });
      continue;
    }
    const raw = index.byEntryId.get(entryId);
    if (!raw)
      return `Entry ${entryId} of ${fold.id} is no longer on this branch.`;
    edits.push({ targetId: entryId, replacement: { content: raw.rawContent } });
  }
  return { record: { kind: "unfold", id: fold.id }, edits, fold };
}

export interface Candidate {
  from: number;
  to: number;
  messages: number;
  tokens: number;
  /**
   * Estimated net tokens folding would save with an empty summary: removable
   * content minus placeholder, carrier, and header costs.
   */
  saves: number;
  /** Tokens folding would remove that lie past the last nudge. */
  newTokens: number;
  toolShare: number;
}

/**
 * Split the foldable part of the context at user messages (task-phase
 * boundaries) and keep the segments that pass the same checks as the fold tool.
 */
export function candidates(index: FoldIndex, config: Config): Candidate[] {
  const out: Candidate[] = [];
  const { visible } = index;
  const starts: number[] = [];
  visible.forEach((v, i) => {
    if (v.role === "user" || v.role === "custom") starts.push(i);
  });
  for (let s = 0; s < starts.length; s++) {
    const i = starts[s]!;
    const next = starts[s + 1] ?? visible.length;
    const seg = visible.slice(i, next);
    const lastTagged = [...seg].reverse().find((e) => e.role !== "assistant");
    if (!lastTagged) continue;
    const range = resolveRange(index, visible[i]!.ref, lastTagged.ref, config);
    if (typeof range === "string") continue;
    // Price candidates the way planFold does, with an empty summary: a range
    // whose net savings are non-positive would be refused, so don't offer it.
    const saves = estimatedNetSavings(index, range);
    if (saves <= 0) continue;
    const hidden = range.entries.slice(1);
    out.push({
      from: range.from,
      to: range.through,
      messages: range.entries.length,
      tokens: range.tokens,
      saves,
      newTokens: removableTokens(
        hidden.filter((e) => e.ref > index.nudgeThrough),
      ),
      toolShare:
        range.tokens > 0
          ? sumTokens(hidden.filter((e) => e.role === "toolResult")) /
            range.tokens
          : 0,
    });
  }
  return out;
}

/**
 * The nudge for the next request, if one is due. It lists every candidate,
 * but only once nudgeMinTokens of foldable content lies past the last nudge's
 * `through`: a declined nudge does not repeat, a fold does not hold the next
 * one back, and an unfold does not bring it straight back. The nudge record
 * lives on the branch, so this follows /tree and survives restarts.
 */
export function planNudge(
  index: FoldIndex,
  config: Config,
): { text: string; through: number } | undefined {
  const cands = candidates(index, config);
  const fresh = cands.reduce((sum, c) => sum + c.newTokens, 0);
  if (cands.length === 0 || fresh < config.nudgeMinTokens) return undefined;
  return {
    text: nudgeText(cands, config),
    through: Math.max(...cands.map((c) => c.to)),
  };
}

export function nudgeText(cands: Candidate[], config: Config): string {
  const top = [...cands]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, config.nudgeMaxCandidates)
    .sort((a, b) => a.from - b.from);
  const lines = top.map(
    (c) =>
      `- m${c.from} to m${c.to}: ${c.messages} messages, ~${formatK(c.tokens)} tokens, folding saves ~${formatK(c.saves)} (${Math.round(c.toolShare * 100)}% tool output)`,
  );
  return [
    "<context-fold>",
    "Efficiency note, not an overflow warning: folding keeps a range's prose verbatim and removes its tool output.",
    "Fold the ones the current step no longer needs, at a natural pause; skip any you still rely on.",
    ...lines,
    "</context-fold>",
  ].join("\n");
}

/** Prefix a context message with its ref tag. Assistant messages stay untagged. */
export function tagMessage(m: AgentMessage, ref: number): AgentMessage {
  const tag = `[m${ref}]`;
  if (m.role === "user" || m.role === "custom") {
    if (typeof m.content === "string")
      return { ...m, content: `${tag} ${m.content}` };
    return { ...m, content: [{ type: "text", text: tag }, ...m.content] };
  }
  if (m.role === "toolResult") {
    return { ...m, content: [{ type: "text", text: tag }, ...m.content] };
  }
  return m;
}

/** Append a note to the last message, or as a new user message if it's an assistant reply. */
export function appendNote(
  messages: AgentMessage[],
  note: string,
): AgentMessage[] {
  const last = messages.at(-1);
  if (!last) return messages;
  const rest = messages.slice(0, -1);
  if (last.role === "user" || last.role === "custom") {
    const content =
      typeof last.content === "string"
        ? `${last.content}\n\n${note}`
        : [...last.content, { type: "text" as const, text: note }];
    return [...rest, { ...last, content }];
  }
  if (last.role === "toolResult") {
    return [
      ...rest,
      { ...last, content: [...last.content, { type: "text", text: note }] },
    ];
  }
  return [
    ...messages,
    // Its own clock: the note is a new message, not part of the reply it follows.
    { role: "user", content: note, timestamp: Date.now() },
  ];
}
