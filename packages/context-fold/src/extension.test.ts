/**
 * End-to-end: a real Pi session driven by a scripted model. Checks that a fold
 * reaches the next provider request, survives closing Pi and resuming the
 * session, and that unfold brings the originals back.
 */

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  type AssistantMessage,
  type Message,
  type Model,
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import {
  type AgentSession,
  type ExtensionAPI,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  createAgentSession,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { STATE_TYPE } from "./fold";
import { createContextFold } from "./index";

type Content = AssistantMessage["content"];
type Step = (messages: Message[]) => Content;

const BIG = (id: string) => `RESULT-${id} ${"y".repeat(3000)}`;

function textOf(m: Message): string {
  const c = (m as { content: unknown }).content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c
    .map((b: Record<string, unknown>) =>
      b.type === "text"
        ? String(b.text)
        : b.type === "toolCall"
          ? JSON.stringify(b.arguments)
          : "",
    )
    .join("\n");
}

function refOf(messages: Message[], needle: string): string {
  const m = messages.find(
    (x) => x.role !== "assistant" && textOf(x).includes(needle),
  );
  const tag = m && /\[(m\d+)\]/.exec(textOf(m));
  if (!tag) throw new Error(`no tagged message containing ${needle}`);
  return tag[1]!;
}

const say =
  (text: string): Step =>
  () => [{ type: "text", text }];
const callTool =
  (
    name: string,
    args: (messages: Message[]) => Record<string, unknown>,
  ): Step =>
  (messages) => [
    {
      type: "toolCall",
      id: `call-${name}-${messages.length}`,
      name,
      arguments: args(messages) as never,
    },
  ];

/** Called when a "wait" tool call starts running. */
let waitStarted: (() => void) | undefined;

/** A step that makes the provider request fail instead of answering. */
class ProviderDown extends Error {}
const fail: Step = () => {
  throw new ProviderDown("provider down");
};

/** A provider that answers from a script and records every request. */
function scripted(steps: Step[], requests: Message[][], contextWindow: number) {
  return (pi: ExtensionAPI) => {
    pi.registerTool({
      name: "lookup",
      label: "Lookup",
      description: "Look something up",
      parameters: Type.Object({ id: Type.String() }),
      async execute(_id, params) {
        return {
          content: [{ type: "text", text: BIG(params.id) }],
          details: undefined,
        };
      },
    });
    pi.registerTool({
      name: "wait",
      label: "Wait",
      description: "Run until cancelled",
      parameters: Type.Object({}),
      async execute(_id, _params, signal) {
        waitStarted?.();
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("cancelled");
      },
    });
    pi.registerProvider("scripted", {
      baseUrl: "http://scripted.invalid",
      apiKey: "test",
      api: "scripted",
      models: [
        {
          id: "model",
          name: "Scripted",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow,
          maxTokens: 4096,
        },
      ],
      streamSimple(model, context) {
        // What a real provider sends: pi-ai's providers drop errored and
        // aborted replies and answer orphaned tool calls before they build
        // the request.
        const messages = transformMessages(
          structuredClone(context.messages),
          model,
        );
        requests.push(messages);
        const step = steps.shift();
        if (!step) throw new Error("script exhausted");
        let content: Content = [];
        let failure: string | undefined;
        try {
          content = step(messages);
        } catch (err) {
          if (!(err instanceof ProviderDown)) throw err;
          failure = err.message;
        }
        const message: AssistantMessage = {
          role: "assistant",
          content,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 1000,
            output: 10,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 1010,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: failure
            ? "error"
            : content.some((b) => b.type === "toolCall")
              ? "toolUse"
              : "stop",
          errorMessage: failure,
          timestamp: Date.now(),
        };
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          stream.push({ type: "start", partial: message });
          if (failure) {
            stream.push({ type: "error", reason: "error", error: message });
            return;
          }
          stream.push({
            type: "done",
            reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
            message,
          });
        });
        return stream;
      },
    });
  };
}

async function start(
  dir: string,
  steps: Step[],
  requests: Message[][],
  opts: {
    contextWindow: number;
    fold: Parameters<typeof createContextFold>[0];
    /** Resume this session instead of starting a new one. */
    sessionFile?: string;
  },
) {
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    // A failed request ends the run, so a test decides when the next one goes.
    retry: { enabled: false },
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: join(dir, "agent"),
    settingsManager,
    extensionFactories: [
      scripted(steps, requests, opts.contextWindow),
      createContextFold(opts.fold),
    ],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "You are a test model.",
  });
  await resourceLoader.reload();
  const sessionManager = opts.sessionFile
    ? SessionManager.open(opts.sessionFile, join(dir, "sessions"))
    : SessionManager.create(dir, join(dir, "sessions"));
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: join(dir, "agent"),
    resourceLoader,
    settingsManager,
    sessionManager,
    noTools: "builtin",
  });
  const model = session.modelRuntime.getModel("scripted", "model") as
    Model<string> | undefined;
  assert.ok(model, "scripted model registered");
  await session.setModel(model);
  return { session, sessionManager };
}

/**
 * Send a prompt once the clock has moved on. The scripted model answers
 * within a millisecond, and two user messages sharing a timestamp lose their
 * refs (see messageKey), which no typed conversation runs into.
 */
async function prompt(session: AgentSession, text: string) {
  const sent = Date.now();
  while (Date.now() === sent) await new Promise((r) => setTimeout(r, 1));
  await session.prompt(text);
}

/** Close Pi the way quitting does: settle the run, shut down, dispose. */
async function quit(session: AgentSession) {
  await session.abort();
  await session.extensionRunner.emit({
    type: "session_shutdown",
    reason: "quit",
  });
  session.dispose();
}

const noteIn = (request: Message[]) =>
  /<context-fold>/.test(request.map(textOf).join("\n"));

describe("context-fold in a Pi session", () => {
  const dir = mkdtempSync(join(tmpdir(), "context-fold-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("folds a finished task, persists it, and restores it", async () => {
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("X is 42."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Y is done."),
      say("You're welcome."),
      callTool("fold", (m) => ({
        from: refOf(m, "Now do Y"),
        to: refOf(m, "RESULT-c2"),
        summary: "Did Y: lookup c2 succeeded; nothing left to do.",
      })),
      say("Folded."),
      callTool("unfold", () => ({ id: "f1" })),
      say("Restored."),
    ];

    const { session, sessionManager } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 3 },
    });
    try {
      await prompt(session, "Investigate X");
      await prompt(session, "Now do Y");
      await prompt(session, "Thanks");

      // Messages are tagged before folding.
      const beforeFold = requests.at(-1)!;
      assert.match(
        textOf(beforeFold.find((m) => m.role === "user")!),
        /^\[m\d+\]\s+Investigate X/,
      );

      await prompt(session, "Fold the Y task");
      const folded = requests.at(-1)!;
      const all = folded.map(textOf).join("\n");
      assert.doesNotMatch(all, /RESULT-c2/, "folded tool output is gone");
      assert.match(all, /RESULT-c1/, "the first task is untouched");
      assert.match(
        all,
        /\[fold f1: m\d+ to m\d+ — tool calls, their results, and thinking removed/,
      );
      const summary = folded.find((m) =>
        textOf(m).includes("Did Y: lookup c2 succeeded"),
      );
      assert.equal(summary?.role, "assistant", "the summary is the model's");
      assert.match(all, /\[m\d+\]\nNow do Y/, "the request stays verbatim");
      assert.match(
        all,
        /\(stored in fold f1\)/,
        "summary dropped from the call arguments",
      );
      assert.equal(
        all.match(/Did Y: lookup c2 succeeded/g)?.length,
        1,
        "summary appears once",
      );

      // The fold is in the session file and applies after reopening it.
      const file = sessionManager.getSessionFile();
      assert.ok(file);
      const reopened = SessionManager.open(file, join(dir, "sessions"));
      const reopenedText = reopened
        .buildSessionContext()
        .messages.map((m) => textOf(m as Message))
        .join("\n");
      assert.doesNotMatch(reopenedText, /RESULT-c2/);
      assert.match(reopenedText, /\[fold f1/);
      // Raw history still holds the original.
      assert.ok(
        reopened
          .getEntries()
          .some(
            (e) =>
              e.type === "message" &&
              textOf(e.message as Message).includes("RESULT-c2"),
          ),
      );

      await prompt(session, "Bring Y back");
      const restored = requests.at(-1)!.map(textOf).join("\n");
      assert.match(restored, /RESULT-c2/, "unfold restored the tool output");
      assert.doesNotMatch(restored, /\[fold f1/);
      assert.match(
        restored,
        /Queued the restore of f1 \(m\d+ to m\d+, ~\d+ tokens\)/,
        "unfold says how much it brought back",
      );
      assert.equal(steps.length, 0, "script fully consumed");
    } finally {
      session.dispose();
    }
  });

  it("refuses a second fold overlapping the first in the same batch", async () => {
    const requests: Message[][] = [];
    const args = (m: Message[]) => ({
      from: refOf(m, "Now do Y"),
      to: refOf(m, "RESULT-c2"),
      summary: "Did Y: lookup c2 succeeded.",
    });
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("X is 42."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Y is done."),
      say("You're welcome."),
      // Both fold calls name the same finished task in one batch; the
      // order they run in is not fixed, so assert the outcome, not who won.
      (m) => [
        {
          type: "toolCall",
          id: "fold-a",
          name: "fold",
          arguments: args(m) as never,
        },
        {
          type: "toolCall",
          id: "fold-b",
          name: "fold",
          arguments: args(m) as never,
        },
      ],
      say("Handled."),
    ];

    const { session } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 3 },
    });
    try {
      await prompt(session, "Investigate X");
      await prompt(session, "Now do Y");
      await prompt(session, "Thanks");
      await prompt(session, "Fold both ways");

      const after = requests.at(-1)!.map(textOf).join("\n");
      assert.equal(
        (after.match(/Queued fold f1 of m\d+ to m\d+/g) ?? []).length,
        1,
        "exactly one fold applies",
      );
      assert.equal(
        (after.match(/overlaps another fold/g) ?? []).length,
        1,
        "the overlapping call is refused",
      );
      assert.match(after, /\[fold f1/);
      assert.equal(steps.length, 0, "script fully consumed");
    } finally {
      session.dispose();
    }
  });

  it("applies a fold and restores it within one run", async () => {
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("X is 42."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Y is done."),
      say("You're welcome."),
      (m) => [
        {
          type: "toolCall",
          id: "fold-1",
          name: "fold",
          arguments: {
            from: refOf(m, "Now do Y"),
            to: refOf(m, "RESULT-c2"),
            summary: "Did Y: lookup c2 succeeded.",
          } as never,
        },
      ],
      () => [
        {
          type: "toolCall",
          id: "unfold-1",
          name: "unfold",
          arguments: { id: "f1" } as never,
        },
      ],
      say("Back in one run."),
    ];

    const { session } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 3 },
    });
    try {
      await prompt(session, "Investigate X");
      await prompt(session, "Now do Y");
      await prompt(session, "Thanks");
      await prompt(session, "Fold then restore");

      // turn_end flushes the fold right after the fold call's message, so the
      // unfold request within the same run already sees it folded...
      const folded = requests[6]!.map(textOf).join("\n");
      assert.match(folded, /\[fold f1/, "the fold reaches the next request");
      assert.doesNotMatch(folded, /RESULT-c2/);
      // ...and the restore lands before the run's final request.
      const restored = requests[7]!.map(textOf).join("\n");
      assert.match(restored, /RESULT-c2/, "unfold restores within the run");
      assert.doesNotMatch(restored, /\[fold f1/);
      assert.equal(steps.length, 0, "script fully consumed");
    } finally {
      session.dispose();
    }
  });

  it("nudges past the threshold and reports bad ranges to the model", async () => {
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("Done one."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Done two."),
      // The latest request is protected: the tool must refuse.
      callTool("fold", (m) => ({
        from: refOf(m, "Second task"),
        to: refOf(m, "Tidy up"),
        summary: "two",
      })),
      say("Understood."),
    ];
    // 1000 reported input tokens in a 1500 window: ~67% used.
    const { session } = await start(dir, steps, requests, {
      contextWindow: 1500,
      fold: { recentKeep: 1, nudgeMinTokens: 500 },
    });
    try {
      await prompt(session, "First task");
      await prompt(session, "Second task");
      await prompt(session, "Tidy up");

      const nudged = requests[4]!.map(textOf).join("\n");
      assert.match(nudged, /<context-fold>/);
      assert.match(nudged, /m\d+ to m\d+: 4 messages/);

      const afterError = requests[5]!;
      assert.doesNotMatch(
        afterError.map(textOf).join("\n"),
        /<context-fold>/,
        "the nudge does not repeat until more becomes foldable",
      );
      const result = afterError.find(
        (m) => m.role === "toolResult" && textOf(m).includes("protected"),
      );
      assert.ok(result, "the refusal reached the model as a tool result");
      assert.equal((result as { isError?: boolean }).isError, true);
      assert.match(
        afterError.map(textOf).join("\n"),
        /RESULT-c2/,
        "nothing was folded",
      );
    } finally {
      session.dispose();
    }
  });

  it("nudges on the absolute token cap below the percent threshold", async () => {
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("Done one."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Done two."),
      callTool("fold", (m) => ({
        from: refOf(m, "First task"),
        to: refOf(m, "RESULT-c1"),
        summary: "one",
      })),
      say("Understood."),
    ];
    // 1000 reported input tokens in a 1500 window: ~67% used. That is below
    // the 90% percent threshold, so only the 800-token absolute cap can
    // trigger the nudge here.
    const { session } = await start(dir, steps, requests, {
      contextWindow: 1500,
      fold: {
        recentKeep: 1,
        nudgeMinTokens: 500,
        nudgePercent: 90,
        nudgeAbsoluteTokens: 800,
      },
    });
    try {
      await prompt(session, "First task");
      await prompt(session, "Second task");
      await prompt(session, "Tidy up");

      const nudged = requests[4]!.map(textOf).join("\n");
      assert.match(nudged, /<context-fold>/);
      assert.match(nudged, /m\d+ to m\d+: 4 messages/);
    } finally {
      session.dispose();
    }
  });

  it("nudges again once more becomes foldable, and persists the baseline", async () => {
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("Done one."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Done two."),
      callTool("lookup", () => ({ id: "c3" })),
      say("Done three."),
      say("All tidy."),
    ];
    // 1000 reported input tokens clears the 800-token absolute cap on every
    // request that has a response to learn from; the percent threshold stays
    // far away in the 200k window.
    const { session, sessionManager } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 1, nudgeMinTokens: 400, nudgeAbsoluteTokens: 800 },
    });
    try {
      await prompt(session, "First task");
      await prompt(session, "Second task");
      await prompt(session, "Third task");
      await prompt(session, "Tidy up");

      // Each finished task adds ~770 foldable tokens, past the 400 needed:
      // the nudge shows on the request that follows each one, and never
      // while the next task is still running.
      assert.deepEqual(requests.map(noteIn), [
        false, // task one running
        false,
        true, // task one done
        false,
        true, // task two done
        false,
        true, // task three done
      ]);

      // Each nudge writes how far it reached at turn_end, so a resumed
      // session counts new work from there instead of re-nudging at once.
      const nudges = sessionManager
        .getEntries()
        .filter(
          (e) =>
            e.type === "custom" &&
            e.customType === STATE_TYPE &&
            (e.data as { kind?: unknown })?.kind === "nudge",
        )
        .map((n) => (n as { data: { through: unknown } }).data.through);
      assert.equal(nudges.length, 3, "one record per nudge");
      assert.ok(
        nudges.every((through) => typeof through === "number"),
        "a record holds a message ref",
      );
      const refs = nudges as number[];
      assert.deepEqual(
        refs,
        [...refs].sort((a, b) => a - b),
        "each nudge reaches further than the last",
      );
      assert.equal(new Set(refs).size, refs.length);
    } finally {
      session.dispose();
    }
  });
});

describe("a nudge on a failed request", () => {
  const dir = mkdtempSync(join(tmpdir(), "context-fold-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("is sent again, and only then counts as shown", async () => {
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("lookup", () => ({ id: "c1" })),
      say("Done one."),
      callTool("lookup", () => ({ id: "c2" })),
      say("Done two."),
      fail,
      say("Done three."),
      say("Done four."),
    ];
    const { session, sessionManager } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 1, nudgeMinTokens: 400, nudgeAbsoluteTokens: 800 },
    });
    const nudges = () =>
      sessionManager
        .getEntries()
        .filter(
          (e) =>
            e.type === "custom" &&
            e.customType === STATE_TYPE &&
            (e.data as { kind?: unknown })?.kind === "nudge",
        ).length;
    try {
      await prompt(session, "First task");
      await prompt(session, "Second task");
      assert.ok(noteIn(requests[2]!), "task one done");
      assert.equal(nudges(), 1);

      await prompt(session, "Third task");
      assert.ok(noteIn(requests[4]!), "task two done");
      assert.equal(nudges(), 1, "a failed request records no nudge");

      await prompt(session, "Third task again");
      assert.ok(
        noteIn(requests[5]!),
        "the model never saw the last note, so it is sent again",
      );
      assert.equal(nudges(), 2);

      await prompt(session, "Fourth task");
      assert.ok(!noteIn(requests[6]!), "a delivered note is not repeated");
    } finally {
      session.dispose();
    }
  });
});

describe("after Pi is closed and the session resumed", () => {
  const dir = mkdtempSync(join(tmpdir(), "context-fold-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps its folds, numbers new ones on, and unfolds old ones", async () => {
    const before = await start(
      dir,
      [
        callTool("lookup", () => ({ id: "c1" })),
        say("X is 42."),
        callTool("lookup", () => ({ id: "c2" })),
        say("Y is done."),
        say("You're welcome."),
        callTool("fold", (m) => ({
          from: refOf(m, "Now do Y"),
          to: refOf(m, "RESULT-c2"),
          summary: "Did Y: lookup c2 succeeded.",
        })),
        say("Folded."),
      ],
      [],
      { contextWindow: 200_000, fold: { recentKeep: 3 } },
    );
    let file: string | undefined;
    try {
      await prompt(before.session, "Investigate X");
      await prompt(before.session, "Now do Y");
      await prompt(before.session, "Thanks");
      await prompt(before.session, "Fold the Y task");
      file = before.sessionManager.getSessionFile();
    } finally {
      await quit(before.session);
    }
    assert.ok(file);

    // A new process: a fresh extension instance with nothing in memory.
    const requests: Message[][] = [];
    const steps: Step[] = [
      callTool("fold", (m) => ({
        from: refOf(m, "Investigate X"),
        to: refOf(m, "RESULT-c1"),
        summary: "X: lookup c1 says 42.",
      })),
      say("Folded X."),
      callTool("unfold", () => ({ id: "f1" })),
      say("Y is back."),
    ];
    const { session } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 3 },
      sessionFile: file,
    });
    try {
      await prompt(session, "Fold X too");
      const resumed = requests[0]!.map(textOf).join("\n");
      assert.match(resumed, /\[fold f1/, "the fold still applies");
      assert.doesNotMatch(resumed, /RESULT-c2/);

      const both = requests[1]!.map(textOf).join("\n");
      assert.match(both, /Queued fold f2 /, "fold ids carry on");
      assert.match(both, /\[fold f2/);
      assert.doesNotMatch(both, /RESULT-c1/);

      await prompt(session, "Bring Y back");
      const restored = requests[3]!.map(textOf).join("\n");
      assert.match(restored, /RESULT-c2/, "a fold from before unfolds");
      assert.doesNotMatch(restored, /\[fold f1/);
      assert.match(restored, /\[fold f2/, "the other fold stays");
      assert.equal(steps.length, 0, "script fully consumed");
    } finally {
      await quit(session);
    }
  });

  it("keeps a fold queued in a turn Pi was closed during", async () => {
    // The fold runs, then a second call in the same batch is still running
    // when Pi is closed.
    const before = await start(
      dir,
      [
        callTool("lookup", () => ({ id: "c1" })),
        say("X is 42."),
        callTool("lookup", () => ({ id: "c2" })),
        say("Y is done."),
        (m) => [
          {
            type: "toolCall",
            id: "fold-y",
            name: "fold",
            arguments: {
              from: refOf(m, "Now do Y"),
              to: refOf(m, "RESULT-c2"),
              summary: "Did Y: lookup c2 succeeded.",
            } as never,
          },
          { type: "toolCall", id: "wait-1", name: "wait", arguments: {} },
        ],
      ],
      [],
      { contextWindow: 200_000, fold: { recentKeep: 1 } },
    );
    let file: string | undefined;
    try {
      await prompt(before.session, "Investigate X");
      await prompt(before.session, "Now do Y");
      const started = new Promise<void>((resolve) => (waitStarted = resolve));
      const run = prompt(before.session, "Fold Y, then wait");
      await started;
      file = before.sessionManager.getSessionFile();
      await quit(before.session);
      await run.catch(() => {});
    } finally {
      waitStarted = undefined;
    }
    assert.ok(file);

    const requests: Message[][] = [];
    const { session } = await start(dir, [say("Back.")], requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 1 },
      sessionFile: file,
    });
    try {
      await prompt(session, "Where were we?");
      // Quitting settles the aborted turn first, turn_end included, so the
      // fold the model was told about is in the session.
      const resumed = requests[0]!.map(textOf).join("\n");
      assert.match(resumed, /Queued fold f1 /);
      assert.match(resumed, /\[fold f1/, "the queued fold applies");
      assert.doesNotMatch(resumed, /RESULT-c2/);
      assert.match(resumed, /\(stored in fold f1\)/);
    } finally {
      await quit(session);
    }
  });

  it("nudges for new work after a fold made before the restart", async () => {
    // Two finished tasks (~770 foldable tokens each) are due a nudge.
    const fold = {
      recentKeep: 1,
      nudgeMinTokens: 1200,
      nudgeAbsoluteTokens: 800,
    };
    const first: Message[][] = [];
    const before = await start(
      dir,
      [
        say("Hi."),
        callTool("lookup", () => ({ id: "c1" })),
        say("Done one."),
        callTool("lookup", () => ({ id: "c2" })),
        say("Done two."),
        callTool("fold", (m) => ({
          from: refOf(m, "Task one"),
          to: refOf(m, "RESULT-c2"),
          summary: "Tasks one and two: looked up c1 and c2.",
        })),
        say("Folded."),
      ],
      first,
      { contextWindow: 200_000, fold },
    );
    let file: string | undefined;
    try {
      await prompt(before.session, "Hello");
      await prompt(before.session, "Task one");
      await prompt(before.session, "Task two");
      await prompt(before.session, "Task three");
      assert.ok(noteIn(first[5]!), "tasks one and two are due a nudge");
      assert.match(first[6]!.map(textOf).join("\n"), /Queued fold f1 /);
      file = before.sessionManager.getSessionFile();
    } finally {
      await quit(before.session);
    }
    assert.ok(file);

    // The fold took both tasks out of the foldable total. New work counts
    // from what the nudge listed, so two new tasks are due the next one.
    const requests: Message[][] = [];
    const { session } = await start(
      dir,
      [
        callTool("lookup", () => ({ id: "c4" })),
        say("Done four."),
        callTool("lookup", () => ({ id: "c5" })),
        say("Done five."),
        say("Done six."),
      ],
      requests,
      { contextWindow: 200_000, fold, sessionFile: file },
    );
    try {
      await prompt(session, "Task four");
      await prompt(session, "Task five");
      await prompt(session, "Task six");
      assert.deepEqual(requests.map(noteIn), [
        false, // only task three's fold call is new
        false,
        false, // task four done: not enough yet
        false,
        true, // task five done
      ]);
    } finally {
      await quit(session);
    }
  });
});

/**
 * Sessions as Pi leaves them behind: written one message at a time, then
 * resumed by a new process.
 */
describe("a resumed session Pi left mid-task", () => {
  const dir = mkdtempSync(join(tmpdir(), "context-fold-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = Date.now() - 60_000;
  const userSaid = (text: string): Message => ({
    role: "user",
    content: text,
    timestamp: clock++,
  });
  const replied = (
    content: Content,
    stopReason: AssistantMessage["stopReason"] = "stop",
  ): AssistantMessage => ({
    role: "assistant",
    content,
    api: "scripted",
    provider: "scripted",
    model: "model",
    usage: {
      input: 1000,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1010,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: clock++,
  });
  const lookup = (id: string): Content[number] => ({
    type: "toolCall",
    id,
    name: "lookup",
    arguments: { id },
  });
  const looked = (id: string, content: unknown): Message =>
    ({
      role: "toolResult",
      toolCallId: id,
      toolName: "lookup",
      content,
      isError: false,
      timestamp: clock++,
    }) as Message;
  /** An opening exchange, so the first task below is not the session's first. */
  const opening = () => [
    userSaid("Hello"),
    replied([{ type: "text", text: "Hi." }]),
  ];

  function written(messages: Message[]): string {
    const sm = SessionManager.create(dir, join(dir, "sessions"));
    for (const m of messages) sm.appendMessage(m);
    const file = sm.getSessionFile();
    assert.ok(file && existsSync(file));
    return file;
  }

  const foldTaskOne = callTool("fold", (m) => ({
    from: refOf(m, "Task one"),
    to: refOf(m, "RESULT-c1"),
    summary: "Task one: lookup c1 succeeded.",
  }));

  it("puts the summary past a reply cut short, where the model sees it", async () => {
    const file = written([
      ...opening(),
      userSaid("Task one"),
      // Escape while the reply streamed: pi-ai drops it from every request.
      replied([{ type: "text", text: "Let me think" }], "aborted"),
      userSaid("Go on with task one"),
      replied([lookup("c1")], "toolUse"),
      looked("c1", [{ type: "text", text: BIG("c1") }]),
      replied([{ type: "text", text: "Done one." }]),
    ]);
    const requests: Message[][] = [];
    const steps = [foldTaskOne, say("Folded.")];
    const { session } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 1 },
      sessionFile: file,
    });
    try {
      await prompt(session, "Fold task one");
      const folded = requests[1]!;
      const all = folded.map(textOf).join("\n");
      assert.match(all, /Queued fold f1 /);
      assert.doesNotMatch(all, /RESULT-c1/);
      const summary = folded.find((m) =>
        textOf(m).includes("Task one: lookup c1 succeeded."),
      );
      assert.equal(summary?.role, "assistant", "the summary reaches the model");
    } finally {
      await quit(session);
    }
  });

  it("folds tool calls cut short by Escape or by Pi closing", async () => {
    const file = written([
      ...opening(),
      userSaid("Task one"),
      // Escape while the reply streamed a tool call: it never ran.
      replied([{ type: "text", text: "Let me" }, lookup("partial")], "aborted"),
      userSaid("Go on with task one"),
      replied([lookup("c1")], "toolUse"),
      looked("c1", [{ type: "text", text: BIG("c1") }]),
      // Pi was closed while c2 ran: its result never reached the file.
      replied([lookup("c2")], "toolUse"),
    ]);
    const requests: Message[][] = [];
    const steps = [
      foldTaskOne,
      say("Folded."),
      callTool("unfold", () => ({ id: "f1" })),
      say("Restored."),
    ];
    const { session } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 1 },
      sessionFile: file,
    });
    try {
      await prompt(session, "Pi was closed; fold task one");
      const resumed = requests[0]!.map(textOf).join("\n");
      assert.doesNotMatch(resumed, /Let me/, "pi-ai drops the aborted reply");
      assert.match(resumed, /No result provided/, "and answers the cut call");

      const folded = requests[1]!.map(textOf).join("\n");
      assert.match(folded, /Queued fold f1 /);
      assert.doesNotMatch(folded, /RESULT-c1/);
      assert.doesNotMatch(folded, /No result provided/, "the cut call folded");

      await prompt(session, "Restore it");
      const restored = requests[3]!.map(textOf).join("\n");
      assert.match(restored, /RESULT-c1/);
      assert.match(restored, /No result provided/);
      assert.equal(steps.length, 0, "script fully consumed");
    } finally {
      await quit(session);
    }
  });

  it("restores a message saved without content", async () => {
    // Old, forked or hand-edited session files can hold null content.
    const file = written([
      ...opening(),
      userSaid("Task one"),
      replied([lookup("c0")], "toolUse"),
      looked("c0", null),
      replied([lookup("c1")], "toolUse"),
      looked("c1", [{ type: "text", text: BIG("c1") }]),
      replied([{ type: "text", text: "Done one." }]),
    ]);
    const requests: Message[][] = [];
    const steps = [
      foldTaskOne,
      say("Folded."),
      callTool("unfold", () => ({ id: "f1" })),
      say("Restored."),
    ];
    const { session } = await start(dir, steps, requests, {
      contextWindow: 200_000,
      fold: { recentKeep: 1 },
      sessionFile: file,
    });
    try {
      await prompt(session, "Fold task one");
      assert.doesNotMatch(requests[1]!.map(textOf).join("\n"), /RESULT-c1/);
      await prompt(session, "Restore it");
      const restored = requests[3]!.map(textOf).join("\n");
      assert.match(restored, /RESULT-c1/, "the restore was written");
      assert.doesNotMatch(restored, /\[fold f1/);
      assert.equal(steps.length, 0, "script fully consumed");
    } finally {
      await quit(session);
    }
  });
});

describe("tool rendering", () => {
  type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
  const tools = new Map<string, Tool>();
  createContextFold()({
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    on: () => {},
  } as unknown as ExtensionAPI);
  const theme = {
    fg: (_color: string, s: string) => s,
    bold: (s: string) => s,
  } as never;
  const lines = (c: { render(width: number): readonly string[] }) =>
    c
      .render(80)
      .map((l) => l.trimEnd())
      .join("\n");

  it("shows the folded range and the summary", () => {
    const call = tools.get("fold")!.renderCall!(
      { from: "m5", to: "m9", summary: "Did Y." } as never,
      theme,
      {} as never,
    );
    assert.equal(lines(call), "fold m5 to m9\nDid Y.");
  });

  it("shows the fold being restored and the outcome", () => {
    const tool = tools.get("unfold")!;
    const call = tool.renderCall!({ id: "f1" } as never, theme, {} as never);
    assert.equal(lines(call), "unfold f1");
    const result = tool.renderResult!(
      {
        content: [{ type: "text", text: "No active fold named f9." }],
      } as never,
      {} as never,
      theme,
      { isError: true } as never,
    );
    assert.equal(lines(result), "No active fold named f9.");
  });
});
