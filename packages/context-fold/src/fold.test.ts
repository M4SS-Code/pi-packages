import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type {
  ProjectedSessionEntry,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  type AgentMessage,
  type Config,
  type FoldIndex,
  STATE_TYPE,
  appendNote,
  buildIndex,
  candidates,
  nudgeText,
  parseRef,
  planFold,
  planNudge,
  planUnfold,
  resolveRange,
  tagMessage,
} from "./fold";

const config: Config = {
  recentKeep: 3,
  nudgePercent: 50,
  nudgeMinTokens: 100,
  nudgeMaxCandidates: 6,
  nudgeAbsoluteTokens: 100_000,
};

const BIG = "x".repeat(2000);
let clock = 1_000;
let nextId = 0;

function entry(message: Record<string, unknown>): SessionEntry {
  const id = `e${++nextId}`;
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date(clock).toISOString(),
    message: { timestamp: clock++, ...message },
  } as unknown as SessionEntry;
}

const user = (text: string) => entry({ role: "user", content: text });
const call = (id: string) =>
  entry({
    role: "assistant",
    content: [{ type: "toolCall", id, name: "lookup", arguments: { q: id } }],
    api: "test",
    provider: "test",
    model: "test",
    usage: {},
    stopReason: "toolUse",
  });
const result = (id: string) =>
  entry({
    role: "toolResult",
    toolCallId: id,
    toolName: "lookup",
    content: [{ type: "text", text: BIG }],
    isError: false,
  });
const reply = (text: string) =>
  entry({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "test",
    provider: "test",
    model: "test",
    usage: {},
    stopReason: "stop",
  });
/** A reply cut short by Escape while it streamed a tool call. */
const aborted = (id: string) =>
  entry({
    role: "assistant",
    content: [
      { type: "text", text: "Let me look" },
      { type: "toolCall", id, name: "lookup", arguments: {} },
    ],
    api: "test",
    provider: "test",
    model: "test",
    usage: {},
    stopReason: "aborted",
  });

/** A context-fold state record as it lands in the session file. */
const stateEntry = (data: unknown, id: string): SessionEntry =>
  ({
    type: "custom",
    id,
    parentId: null,
    timestamp: "",
    customType: STATE_TYPE,
    data,
  }) as unknown as SessionEntry;

/** Three finished tasks, a short exchange, and a fresh request: refs m1..m16. */
function conversation(): SessionEntry[] {
  return [
    user("start task"), // m1, first request: protected
    call("c1"), // m2
    result("c1"), // m3
    reply("task one done"), // m4
    user("task two"), // m5
    call("c2"), // m6
    result("c2"), // m7
    reply("task two done"), // m8
    user("task three"), // m9
    call("c3"), // m10
    result("c3"), // m11
    reply("task three done"), // m12
    user("thanks"), // m13
    reply("sure"), // m14: recent
    user("latest"), // m15: protected
    reply("on it"), // m16: recent
  ];
}

/** A short exchange and a fresh request, as conversation() ends. */
function tail(): SessionEntry[] {
  return [user("thanks"), reply("sure"), user("latest"), reply("on it")];
}

/**
 * Mirror Pi's projection: latest context_edit per target wins, and missing
 * content projects as empty.
 */
function project(branch: SessionEntry[]): ProjectedSessionEntry[] {
  const edits = new Map<string, unknown>();
  for (const e of branch)
    if (e.type === "context_edit") edits.set(e.targetId, e.replacement);
  const toMessage = (e: SessionEntry): AgentMessage | undefined => {
    if (e.type === "message") {
      const content = (e.message as { content?: unknown }).content ?? [];
      return { ...e.message, content } as AgentMessage;
    }
    if (e.type === "custom_message")
      return {
        role: "custom",
        customType: e.customType,
        content: e.content,
        display: e.display,
        timestamp: Date.parse(e.timestamp) || 0,
      } as unknown as AgentMessage;
    return undefined;
  };
  return branch.flatMap((e) => {
    const base = toMessage(e);
    if (!base) return [];
    if (!edits.has(e.id)) return [{ sourceEntry: e, messages: [base] }];
    const r = edits.get(e.id) as { content: unknown } | null;
    if (r === null) return [{ sourceEntry: e, messages: [] }];
    return [
      {
        sourceEntry: e,
        messages: [{ ...base, content: r.content } as AgentMessage],
      },
    ];
  });
}

function index(branch: SessionEntry[]): FoldIndex {
  return buildIndex(branch, project(branch));
}

/** Apply a plan to a branch the way turn_end would. */
function apply(
  branch: SessionEntry[],
  plan: {
    record: unknown;
    edits: Array<{ targetId: string; replacement: unknown }>;
  },
): SessionEntry[] {
  const added = plan.edits.map(
    (e) =>
      ({
        type: "context_edit",
        id: `e${++nextId}`,
        parentId: null,
        timestamp: "",
        ...e,
      }) as SessionEntry,
  );
  const state = {
    type: "custom",
    id: `e${++nextId}`,
    parentId: null,
    timestamp: "",
    customType: STATE_TYPE,
    data: plan.record,
  } as SessionEntry;
  return [...branch, ...added, state];
}

function fold(
  branch: SessionEntry[],
  from: number,
  to: number,
  summary = "short",
) {
  const idx = index(branch);
  const range = resolveRange(idx, from, to, config);
  assert.equal(typeof range, "object", String(range));
  if (typeof range === "string") throw new Error(range);
  const plan = planFold(idx, range, summary);
  if (typeof plan === "string") throw new Error(plan);
  return { plan, branch: apply(branch, plan) };
}

describe("buildIndex", () => {
  it("numbers editable entries in branch order", () => {
    const idx = index(conversation());
    assert.deepEqual(
      idx.visible.map((v) => v.ref),
      Array.from({ length: 16 }, (_, i) => i + 1),
    );
  });

  it("maps context messages back to entries", () => {
    const branch = conversation();
    const idx = index(branch);
    const third = branch[2]!;
    assert.equal(third.type, "message");
    if (third.type !== "message") return;
    const tagged = tagMessage(
      structuredClone(third.message),
      idx.byEntryId.get(third.id)!.ref,
    );
    assert.equal(tagged.role, "toolResult");
    if (tagged.role !== "toolResult") return;
    assert.deepEqual(tagged.content[0], { type: "text", text: "[m3]" });
  });

  it("reads the newest nudge record", () => {
    const base = conversation();
    const withRecords = [
      ...base,
      stateEntry({ kind: "nudge", through: 8 }, "c1"),
      stateEntry({ kind: "nudge", through: 12 }, "c2"),
    ];
    const idx = buildIndex(withRecords, project(withRecords));
    // Records arrive in branch order; the newest nudge wins.
    assert.equal(idx.nudgeThrough, 12);

    for (const data of [
      { kind: "nudge", through: "lots" },
      { kind: "nudge", foldable: 30_000 },
    ]) {
      const branch = [...base, stateEntry(data, "c3")];
      assert.equal(buildIndex(branch, project(branch)).nudgeThrough, 0);
    }
  });

  it("ignores a malformed fold record but keeps its id reserved", () => {
    // A record missing the fields unfold reads must not crash it.
    const branch = [
      ...conversation(),
      stateEntry({ kind: "fold", id: "f1" }, "s1"),
    ];
    const idx = buildIndex(branch, project(branch));
    assert.equal(idx.activeFolds.size, 0);
    assert.match(String(planUnfold(idx, "f1")), /No active fold/);
    // The malformed record still consumed the id, so the next fold is f2.
    const range = resolveRange(idx, 5, 7, config);
    if (typeof range === "string") throw new Error(range);
    const plan = planFold(idx, range, "short");
    if (typeof plan === "string") throw new Error(plan);
    assert.equal(plan.record.id, "f2");
  });

  it("ignores a fold record whose prior edits are malformed", () => {
    const { branch } = fold(conversation(), 5, 7, "short");
    const state = branch.find((e) => e.type === "custom");
    if (state?.type !== "custom") throw new Error("fixture");
    const record = state.data as { entryIds: string[]; prev: object };
    const broken = {
      ...record,
      prev: { ...record.prev, [record.entryIds[0]!]: 42 },
    };
    const edited = branch.map((e) =>
      e === state ? stateEntry(broken, state.id) : e,
    );
    assert.match(String(planUnfold(index(edited), "f1")), /No active fold/);
  });

  it("protects no recent messages when recentKeep is 0", () => {
    const range = resolveRange(index(conversation()), 5, 7, {
      ...config,
      recentKeep: 0,
    });
    assert.notEqual(typeof range, "string");
  });

  it("leaves colliding message keys untagged", () => {
    // Two user messages sharing role and timestamp: the key cannot tell them
    // apart, so neither may borrow the other's ref.
    const mk = (id: string, text: string, ts: number): SessionEntry =>
      ({
        type: "message",
        id,
        parentId: null,
        timestamp: new Date(ts).toISOString(),
        message: { role: "user", content: text, timestamp: ts },
      }) as unknown as SessionEntry;
    const branch = [
      mk("e1", "one", 500),
      mk("e2", "two", 500),
      mk("e3", "three", 600),
    ];
    const idx = buildIndex(branch, project(branch));
    assert.equal(idx.keyToEntryId.has("user|500|"), false);
    assert.equal(idx.keyToEntryId.get("user|600|"), "e3");
  });
});

describe("tagMessage", () => {
  it("leaves assistant messages untouched", () => {
    const branch = conversation();
    const a = branch[1]!;
    if (a.type !== "message") throw new Error("fixture");
    assert.equal(tagMessage(a.message, 2), a.message);
  });

  it("prefixes string user content", () => {
    const m = tagMessage({ role: "user", content: "hi", timestamp: 1 }, 7);
    assert.equal(m.role === "user" && m.content, "[m7] hi");
  });
});

describe("parseRef", () => {
  it("takes a ref bare or as the tag the model sees", () => {
    assert.equal(parseRef("m12"), 12);
    assert.equal(parseRef("[m12]"), 12);
    assert.equal(parseRef(" [m3] "), 3);
  });

  it("rejects anything else", () => {
    for (const value of ["12", "f1", "m", "[m]", "m1x"]) {
      assert.equal(parseRef(value), undefined, value);
    }
  });
});

describe("resolveRange", () => {
  const idx = () => index(conversation());

  it("accepts a whole finished task and pulls in the trailing reply", () => {
    const r = resolveRange(idx(), 5, 7, config);
    assert.equal(typeof r, "object");
    if (typeof r === "string") return;
    assert.deepEqual(
      r.entries.map((e) => e.ref),
      [5, 6, 7, 8],
    );
  });

  it("refuses to start anywhere but a user message", () => {
    assert.match(
      String(resolveRange(idx(), 7, 9, config)),
      /must start at a user message/,
    );
  });

  it("folds the first task and keeps the opening request", () => {
    const r = resolveRange(idx(), 1, 3, config);
    if (typeof r === "string") throw new Error(r);
    assert.deepEqual(
      r.entries.map((e) => e.ref),
      [1, 2, 3, 4],
    );
    assert.equal(r.summaryEntry.ref, 2);
  });

  it("folds after an opening custom message and keeps it", () => {
    const custom = {
      type: "custom_message",
      id: "ctx-1",
      parentId: null,
      timestamp: "",
      customType: "other-ext",
      content: "session context",
      display: true,
    } as unknown as SessionEntry;
    // m1 custom, m2 tool call, m3 result, then the usual conversation.
    const branch = [custom, call("c0"), result("c0"), ...conversation()];
    const r = resolveRange(index(branch), 1, 3, config);
    if (typeof r === "string") throw new Error(r);
    assert.equal(r.entries[0]!.entryId, "ctx-1", "the opening heads the fold");
  });

  it("protects the latest request and the recent zone", () => {
    assert.match(String(resolveRange(idx(), 13, 15, config)), /protected/);
    assert.match(String(resolveRange(idx(), 9, 13, config)), /protected/);
  });

  it("protects everything after the latest request", () => {
    const custom = {
      type: "custom_message",
      id: "reminder",
      parentId: null,
      timestamp: "",
      customType: "other-ext",
      content: "keep going",
      display: false,
    } as unknown as SessionEntry;
    // m17 is an extension's message inside the run m15 started.
    const branch = [
      ...conversation(),
      custom, // m17
      call("c4"), // m18
      result("c4"), // m19
      reply("task four done"), // m20
    ];
    const open = { ...config, recentKeep: 0 };
    assert.match(
      String(resolveRange(index(branch), 17, 19, open)),
      /protected messages: nothing from m15 on/,
    );
    // A newer request finishes that run, and its work can fold.
    const later = [...branch, user("one more")];
    assert.notEqual(typeof resolveRange(index(later), 17, 19, open), "string");
  });

  it("puts the summary on a reply that reached the model", () => {
    // m6 was cut short by Escape mid tool call; pi-ai drops it from every
    // request, so a summary there would vanish with it.
    const branch = [
      ...conversation().slice(0, 4),
      user("task two"), // m5
      aborted("partial"), // m6
      user("task two, again"), // m7
      call("c2"), // m8
      result("c2"), // m9
      reply("task two done"), // m10
      ...tail(), // m11..m14
    ];
    const r = resolveRange(index(branch), 5, 9, config);
    if (typeof r === "string") throw new Error(r);
    assert.equal(r.summaryEntry.ref, 8);
    // The partial call never ran, so it has no result to split from.
    const plan = planFold(index(branch), r, "short");
    if (typeof plan === "string") throw new Error(plan);
    assert.equal(plan.record.summaryId, r.summaryEntry.entryId);
  });

  it("refuses a range whose only reply failed", () => {
    const branch = [
      ...conversation().slice(0, 4),
      user("task two"), // m5
      aborted("partial"), // m6
      user("latest"), // m7
      reply("on it"), // m8
      reply("still on it"), // m9
      reply("nearly"), // m10
    ];
    assert.match(
      String(resolveRange(index(branch), 5, 5, config)),
      /did not fail or get aborted/,
    );
  });

  it("folds a tool call that never got a result", () => {
    // Pi was closed while c2 ran: the call is in the session, its result
    // never made it, and pi-ai stands in an empty result for it.
    const branch = [
      ...conversation().slice(0, 4),
      user("task two"), // m5
      call("c2"), // m6
      user("Pi restarted; carry on"), // m7
      call("c3"), // m8
      result("c3"), // m9
      reply("done"), // m10
      ...tail(), // m11..m14
    ];
    assert.notEqual(typeof resolveRange(index(branch), 5, 9, config), "string");
  });

  it("refuses to split a tool call from its result", () => {
    assert.match(
      String(resolveRange(idx(), 5, 5, config)),
      /splits a tool call/,
    );
  });

  it("rejects unknown and reversed refs", () => {
    assert.match(
      String(resolveRange(idx(), 99, 100, config)),
      /not in the current context/,
    );
    assert.match(String(resolveRange(idx(), 9, 5, config)), /comes before/);
  });

  it("rejects entries already claimed this turn", () => {
    const i = idx();
    const claimed = new Set([i.byRef.get(6)!.entryId]);
    assert.match(String(resolveRange(i, 5, 7, config, claimed)), /overlaps/);
  });
});

describe("planFold", () => {
  it("keeps prose verbatim, summarizes the tool activity, and omits results", () => {
    const { plan, branch } = fold(
      conversation(),
      5,
      7,
      "task two: answer is 42",
    );
    assert.equal(plan.record.id, "f1");
    // m5 (user) and m8 (pure-prose reply) stay untouched: m6 carries the
    // summary, m7 (the tool result) is omitted.
    assert.deepEqual(
      plan.edits.map((e) => e.targetId),
      plan.record.entryIds,
    );
    assert.equal(plan.edits.length, 2);
    const omit = plan.edits.find((e) => e.replacement === null);
    const carrier = plan.edits.find(
      (e) =>
        e.replacement !== null && typeof e.replacement.content === "string",
    );
    assert.ok(omit && carrier, "one omission and one string replacement");
    const summary = carrier!.replacement as { content: string };
    assert.match(
      summary.content,
      /^\[fold f1: m5 to m8 — tool calls, their results, and thinking removed/,
    );
    assert.match(summary.content, /answer is 42/);
    assert.ok(Object.values(plan.record.prev).every((p) => p === "none"));

    const after = index(branch);
    assert.deepEqual(
      after.visible.map((v) => v.ref),
      [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    );
    const request = after.visible.find((v) => v.ref === 5)!;
    assert.equal(
      (request.messages[0] as { content: unknown }).content,
      "task two",
      "the user message stays verbatim",
    );
    const kept = after.visible.find((v) => v.ref === 8)!;
    const keptText = (kept.messages[0] as { content: unknown }).content;
    assert.deepEqual(
      Array.isArray(keptText) ? keptText : [{ type: "text", text: keptText }],
      [{ type: "text", text: "task two done" }],
      "assistant prose stays verbatim",
    );
    const reply = after.visible.find((v) => v.ref === 6)!;
    assert.equal(reply.role, "assistant", "the summary is the model's own");
    assert.match(
      String((reply.messages[0] as { content: unknown }).content),
      /answer is 42/,
    );
    assert.ok(after.activeFolds.has("f1"));
  });

  it("placeholders replies that had only tool calls, keeping the carrier's text", () => {
    const branch = [
      user("start"), // m1
      call("c1"), // m2
      result("c1"), // m3
      reply("task one done"), // m4
      user("task two"), // m5
      reply("halfway through"), // m6: carries the summary
      call("c2"), // m7: no prose — placeholder
      result("c2"), // m8
      user("latest"), // m9
      reply("on it"), // m10
      user("more"), // m11
      reply("again"), // m12
    ];
    const { plan, branch: applied } = fold(branch, 5, 8, "lookup c2 done");
    const placeholder = plan.edits.find(
      (e) =>
        e.replacement !== null &&
        typeof e.replacement.content === "string" &&
        (e.replacement.content as string).startsWith("[fold f1: ran "),
    );
    assert.ok(placeholder, "the call-only reply becomes a placeholder");
    assert.match(
      (placeholder!.replacement as { content: string }).content,
      /^\[fold f1: ran lookup — output removed; unfold\("f1"\) to restore\]$/,
    );
    const carrier = plan.edits.find(
      (e) => e.targetId === plan.record.summaryId,
    )!;
    assert.match(
      (carrier.replacement as { content: string }).content,
      /Retained verbatim[\s\S]*halfway through/,
      "the carrier's own text is kept inside the replacement",
    );
    const after = index(applied);
    assert.deepEqual(
      after.visible.map((v) => v.ref),
      [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12],
      "the tool result is hidden; everything else stays",
    );
  });

  it("needs an assistant reply to hold the summary", () => {
    const branch = [
      user("start"), // m1
      user("a"), // m2
      user("b"), // m3
      user("c"), // m4
      reply("ok"), // m5
      user("latest"), // m6
      reply("on it"), // m7
      reply("still on it"), // m8
    ];
    assert.match(
      String(resolveRange(index(branch), 2, 3, config)),
      /at least one assistant reply/,
    );
  });

  it("refuses summaries that don't save anything", () => {
    const idx = index(conversation());
    const range = resolveRange(idx, 5, 7, config);
    if (typeof range === "string") throw new Error(range);
    assert.match(
      String(planFold(idx, range, "y".repeat(20_000))),
      /save nothing/,
    );
  });

  it("leaves aborted replies untouched and out of the post-fold cost", () => {
    const abortedEntry = aborted("partial");
    const branch = [
      ...conversation().slice(0, 4),
      user("task two"), // m5
      abortedEntry, // m6
      call("c2"), // m7
      result("c2"), // m8
      reply("task two done"), // m9
      ...tail(), // m10..m13
    ];
    const { plan } = fold(branch, 5, 9, "task two summary");
    assert.equal(plan.record.summaryId, index(branch).byRef.get(7)!.entryId);
    assert.ok(
      !plan.record.entryIds.includes(abortedEntry.id),
      "the aborted reply is not edited",
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(plan.record.prev, abortedEntry.id),
      false,
    );
  });

  it("refuses to fold over an existing fold", () => {
    const first = fold(conversation(), 5, 7, "task two summary");
    assert.match(
      String(resolveRange(index(first.branch), 5, 11, config)),
      /overlaps fold f1/,
    );
    // A disjoint range still folds: f1's span is simply left out.
    assert.notEqual(
      typeof resolveRange(index(first.branch), 9, 11, config),
      "string",
    );
  });
});

describe("nested folds and planUnfold", () => {
  it("unfolds disjoint folds independently, each restoring its own layer", () => {
    const first = fold(conversation(), 5, 7, "task two summary");
    const second = fold(first.branch, 9, 11, "task three summary");
    const both = index(second.branch);
    assert.equal(second.plan.record.id, "f2");
    assert.equal(both.activeFolds.size, 2);

    const out = planUnfold(both, "f2");
    if (typeof out === "string") throw new Error(out);
    const restored = index(apply(second.branch, out));
    // Back to the state after f1 alone.
    assert.deepEqual(
      restored.visible.map((v) => v.ref),
      [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    );
    const summary = restored.visible.find((v) => v.ref === 6)!;
    const content = (summary.messages[0] as { content: unknown }).content;
    assert.match(String(content), /\[fold f1/);
    assert.equal(restored.activeFolds.size, 1);

    const inner = planUnfold(restored, "f1");
    if (typeof inner === "string") throw new Error(inner);
    const raw = index(apply(apply(second.branch, out), inner));
    assert.equal(raw.visible.length, 16);
    const call = raw.visible.find((v) => v.ref === 6)!.messages[0];
    assert.ok(
      call?.role === "assistant" && call.content[0]?.type === "toolCall",
      "the original tool call is back",
    );
    assert.equal(raw.activeFolds.size, 0);
  });

  it("unfolds a legacy nested fold outermost first", () => {
    const first = fold(conversation(), 5, 7, "task two summary");
    const inner = index(first.branch);
    const entries = inner.visible.filter((v) => v.ref >= 5 && v.ref <= 11);
    const summaryEntry = entries.find((v) => v.ref === 6);
    if (!summaryEntry) throw new Error("fixture");
    const range = {
      entries,
      summaryEntry,
      from: 5,
      through: 11,
      tokens: entries.slice(1).reduce((sum, e) => sum + e.tokens, 0),
    };
    const plan = planFold(inner, range, "legacy nested summary");
    if (typeof plan === "string") throw new Error(plan);
    const nested = apply(first.branch, plan);
    assert.match(
      String(planUnfold(index(nested), "f1")),
      /f1 is inside f2; unfold f2 first/,
    );
    const outer = planUnfold(index(nested), "f2");
    if (typeof outer === "string") throw new Error(outer);
    const afterOuter = apply(nested, outer);
    assert.equal(index(afterOuter).activeFolds.has("f1"), true);
    const innerOut = planUnfold(index(afterOuter), "f1");
    if (typeof innerOut === "string") throw new Error(innerOut);
    const restored = index(apply(afterOuter, innerOut));
    assert.equal(restored.activeFolds.size, 0);
    assert.equal(restored.visible.find((v) => v.ref === 7)!.role, "toolResult");
  });

  it("refuses folds that compaction removed from context", () => {
    const { branch } = fold(conversation(), 5, 7);
    // Pi's compaction keeps entries from m9 on; earlier ones leave the projection.
    const kept = new Set(
      branch
        .filter((e) => e.type === "message")
        .slice(8)
        .map((e) => e.id),
    );
    const compacted = buildIndex(
      branch,
      project(branch).filter((p) => kept.has(p.sourceEntry.id)),
    );
    assert.match(String(planUnfold(compacted, "f1")), /no longer in context/);
  });

  it("refuses to unfold when compaction dropped part of the fold", () => {
    const { plan, branch } = fold(conversation(), 5, 7);
    // Keep the summary and the rest, drop one folded message: restoring the
    // fold would bring back only part of its messages.
    const dropId = plan.record.entryIds.find(
      (id) => id !== plan.record.summaryId,
    )!;
    const kept = new Set(
      branch
        .filter((e) => e.type === "message")
        .map((e) => e.id)
        .filter((id) => id !== dropId),
    );
    const compacted = buildIndex(
      branch,
      project(branch).filter((p) => kept.has(p.sourceEntry.id)),
    );
    assert.match(String(planUnfold(compacted, "f1")), /no longer in context/);
  });

  it("restores a message stored without content as empty", () => {
    // Old, forked or hand-edited session files can hold null content. Pi
    // projects it as empty and rejects an edit that writes it back as null.
    const empty = entry({
      role: "toolResult",
      toolCallId: "c2",
      toolName: "lookup",
      content: null,
      isError: false,
    });
    const branch = [
      ...conversation().slice(0, 4),
      user("task two"), // m5
      call("c2"), // m6
      empty, // m7
      call("c3"), // m8
      result("c3"), // m9
      reply("done"), // m10
      ...tail(),
    ];
    const folded = fold(branch, 5, 9);
    const out = planUnfold(index(folded.branch), "f1");
    if (typeof out === "string") throw new Error(out);
    const restore = out.edits.find((e) => e.targetId === empty.id);
    assert.deepEqual(restore?.replacement, { content: [] });
  });

  it("rejects unknown fold ids", () => {
    assert.match(
      String(planUnfold(index(conversation()), "f9")),
      /No active fold/,
    );
  });

  it("rejects malformed fold ids before the lookup", () => {
    assert.match(
      String(planUnfold(index(conversation()), "fold1")),
      /must be a fold id like "f3"/,
    );
  });
});

describe("nudge", () => {
  it("shows the savings in the nudge", () => {
    const text = nudgeText(candidates(index(conversation()), config), config);
    assert.match(text, /folding saves ~\d/);
    assert.match(
      text,
      /keeps a range's prose verbatim and removes its tool output/,
    );
  });

  it("lists each finished task as a candidate", () => {
    const cands = candidates(index(conversation()), config);
    assert.deepEqual(
      cands.map((c) => [c.from, c.to]),
      [
        [1, 4],
        [5, 8],
        [9, 12],
      ],
    );
    assert.ok(cands.every((c) => c.toolShare > 0.9));
    const note = nudgeText(cands, config);
    assert.match(note, /m5 to m8/);
    assert.doesNotMatch(note, /%\s+used|percent/i);
  });

  it("does not offer a range that is already folded", () => {
    const { branch } = fold(conversation(), 5, 7, "task two: looked up c2");
    assert.deepEqual(
      candidates(index(branch), config).map((c) => [c.from, c.to]),
      [
        [1, 4],
        [9, 12],
      ],
    );
  });

  it("does not offer a range no summary could shrink", () => {
    // With nothing recent protected, "thanks"/"sure" passes every range
    // check but is smaller than a fold header.
    const cands = candidates(index(conversation()), {
      ...config,
      recentKeep: 0,
    });
    assert.deepEqual(
      cands.map((c) => [c.from, c.to]),
      [
        [1, 4],
        [5, 8],
        [9, 12],
      ],
    );
  });

  it("does not offer a range whose tool output cannot cover fold overhead", () => {
    const tiny = entry({
      role: "toolResult",
      toolCallId: "tiny",
      toolName: "lookup",
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    const branch = [
      user("task"), // m1
      call("tiny"), // m2
      tiny, // m3
      reply("done"), // m4
      ...tail(), // m5..m8
    ];
    const cands = candidates(index(branch), { ...config, recentKeep: 0 });
    assert.ok(
      cands.every((c) => c.from !== 1),
      "the tiny task would be refused by planFold",
    );
  });

  it("stays quiet below the volume threshold", () => {
    assert.equal(
      planNudge(index(conversation()), { ...config, nudgeMinTokens: 10_000 }),
      undefined,
    );
  });

  // Each finished task hides ~500 tokens; two of them clear this threshold.
  const nudging = { ...config, nudgeMinTokens: 800 };
  const task = (n: number) => [
    user(`task ${n}`),
    call(`t${n}`),
    result(`t${n}`),
    reply(`task ${n} done`),
  ];
  /** The branch after a nudge was shown: its record lands at turn end. */
  const nudged = (branch: SessionEntry[]) => {
    const nudge = planNudge(index(branch), nudging);
    assert.ok(nudge, "the branch is due a nudge");
    return [
      ...branch,
      stateEntry({ kind: "nudge", through: nudge.through }, `n${++nextId}`),
    ];
  };

  it("covers everything listed, then waits for new work", () => {
    const nudge = planNudge(index(conversation()), nudging);
    assert.ok(nudge);
    assert.match(nudge.text, /m1 to m4[^]*m5 to m8[^]*m9 to m12/);
    assert.equal(nudge.through, 12);

    // A declined nudge is not repeated, however much is still foldable...
    const declined = nudged(conversation());
    assert.equal(planNudge(index(declined), nudging), undefined);
    // ...until enough new work piles up past it.
    const oneMore = [...declined, ...task(4), ...tail()];
    assert.equal(planNudge(index(oneMore), nudging), undefined);
    const twoMore = [...declined, ...task(4), ...task(5), ...tail()];
    assert.ok(planNudge(index(twoMore), nudging));
  });

  it("nudges again after a fold once new work piles up", () => {
    // Fold everything the nudge listed: the foldable total drops to zero.
    // New work must then count from there, not from the total at the nudge.
    const shown = nudged(conversation());
    const folded = fold(fold(shown, 1, 3).branch, 5, 11).branch;
    assert.deepEqual(candidates(index(folded), nudging), []);
    const later = [...folded, ...task(4), ...task(5), ...tail()];
    const nudge = planNudge(index(later), nudging);
    assert.ok(nudge, "two new tasks are enough");
    assert.ok(nudge.through > 12);
  });

  it("does not nudge again for a range the model unfolded", () => {
    const shown = nudged(conversation());
    const { branch } = fold(shown, 5, 7);
    const out = planUnfold(index(branch), "f1");
    if (typeof out === "string") throw new Error(out);
    const restored = apply(branch, out);
    assert.ok(
      candidates(index(restored), nudging).some((c) => c.from === 5),
      "the range is foldable again",
    );
    assert.equal(planNudge(index(restored), nudging), undefined);
  });

  it("follows the branch it was shown on", () => {
    // Pi's /tree can go back to before the nudge: that branch never saw it.
    const shown = nudged(conversation());
    const before = shown.slice(0, -1);
    assert.ok(planNudge(index(before), nudging));
    assert.equal(planNudge(index(shown), nudging), undefined);
  });
});

describe("appendNote", () => {
  it("adds to a trailing tool result instead of a new message", () => {
    const branch = conversation();
    const t = branch[2]!;
    if (t.type !== "message") throw new Error("fixture");
    const out = appendNote([t.message], "note");
    assert.equal(out.length, 1);
    const last = out[0]!;
    assert.ok(
      last.role === "toolResult" && last.content.at(-1)?.type === "text",
    );
  });

  it("adds to a trailing custom message instead of a new message", () => {
    const m = {
      role: "custom",
      customType: "note",
      content: "context",
      display: true,
      timestamp: 1,
    } as AgentMessage;
    const out = appendNote([m], "note");
    assert.equal(out.length, 1);
    const last = out[0]!;
    assert.equal(last.role === "custom" && last.content, "context\n\nnote");
  });

  it("adds a user message after an assistant reply, timestamped now", () => {
    const branch = conversation();
    const a = branch[3]!;
    if (a.type !== "message") throw new Error("fixture");
    const before = Date.now();
    const out = appendNote([a.message], "note");
    const after = Date.now();
    assert.equal(out.length, 2);
    const note = out[1]!;
    assert.equal(note.role, "user");
    // The note is a new message, not part of the reply it follows.
    const ts = (note as { timestamp?: unknown }).timestamp;
    assert.ok(typeof ts === "number" && ts >= before && ts <= after);
  });
});
