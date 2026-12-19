import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkModel, describeProblem, stripThinking } from "./model-check";

process.env.PI_CODING_AGENT_DIR = mkdtempSync(
  join(tmpdir(), "delegator-test-"),
);
const freshAgentDir = () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(
    join(tmpdir(), "delegator-test-"),
  );
};

const { configPath, loadConfig, saveConfigField } = await import("./config");
const { searcherPath } = await import("./searcher-template");
const { default: extension } = await import("./index");

const ALL = [
  { provider: "hetzner", id: "zai-org/GLM-5.3" },
  { provider: "scaleway", id: "glm-5.3" },
  { provider: "openrouter", id: "glm-5.3" },
  { provider: "anthropic", id: "claude-haiku-5-5" },
];
const AVAILABLE = ALL.filter((m) => m.provider !== "anthropic");

describe("checkModel", () => {
  it("treats an empty model as inheriting the main model", () => {
    assert.equal(checkModel("", ALL, AVAILABLE).status, "inherit");
    assert.equal(checkModel("  ", ALL, AVAILABLE).status, "inherit");
  });

  it("finds provider/id, including IDs that contain a slash", () => {
    const r = checkModel("hetzner/zai-org/GLM-5.3", ALL, AVAILABLE);
    assert.deepEqual(r, { status: "ok", model: ALL[0] });
  });

  it("ignores a thinking suffix", () => {
    assert.equal(stripThinking("scaleway/glm-5.3:high"), "scaleway/glm-5.3");
    assert.equal(stripThinking("a/b:latest"), "a/b:latest");
    assert.equal(
      checkModel("scaleway/glm-5.3:low", ALL, AVAILABLE).status,
      "ok",
    );
  });

  it("accepts a bare ID only when one provider offers it", () => {
    assert.equal(checkModel("zai-org/GLM-5.3", ALL, AVAILABLE).status, "ok");
    assert.deepEqual(checkModel("glm-5.3", ALL, AVAILABLE), {
      status: "ambiguous",
      providers: ["scaleway", "openrouter"],
    });
  });

  it("reports models that are gone or lack credentials", () => {
    assert.equal(
      checkModel("scaleway/glm-4.6", ALL, AVAILABLE).status,
      "unknown",
    );
    assert.equal(
      checkModel("anthropic/claude-haiku-5-5", ALL, AVAILABLE).status,
      "no-auth",
    );
    assert.match(
      describeProblem(
        "scaleway/glm-4.6",
        checkModel("scaleway/glm-4.6", ALL, AVAILABLE),
      )!,
      /does not exist/,
    );
  });
});

describe("saveConfigField", () => {
  beforeEach(freshAgentDir);

  it("changes one field and keeps the rest of the file", () => {
    writeFileSync(
      configPath(),
      JSON.stringify({ blocked_tools: ["web_fetch"], custom_note: "keep me" }),
    );
    saveConfigField("searcher_model", "scaleway/glm-5.3");
    const raw = JSON.parse(readFileSync(configPath(), "utf8"));
    assert.deepEqual(raw, {
      blocked_tools: ["web_fetch"],
      custom_note: "keep me",
      searcher_model: "scaleway/glm-5.3",
    });
    assert.equal(loadConfig().searcher_model, "scaleway/glm-5.3");
  });

  it("refuses to overwrite a file that does not parse", () => {
    writeFileSync(configPath(), "{ broken");
    assert.throws(() => saveConfigField("searcher_model", "x/y"));
    assert.equal(readFileSync(configPath(), "utf8"), "{ broken");
  });
});

/** Just enough of Pi to load the extension and drive its hooks. */
function fakePi(selectAnswer?: string) {
  const notes: { msg: string; level: string }[] = [];
  const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> =
    {};
  let command:
    { handler: (args: string, ctx: unknown) => Promise<void> } | undefined;
  const pi = {
    on: (name: string, fn: (e: unknown, c: unknown) => unknown) =>
      (handlers[name] = fn),
    registerCommand: (_: string, opts: typeof command) => (command = opts),
    getAllTools: () => [{ name: "subagent" }, { name: "web_fetch" }],
    getActiveTools: () => ["subagent", "web_fetch", "read"],
    setActiveTools: () => {},
    sendMessage: () => {},
  };
  const ctx = {
    hasUI: true,
    modelRegistry: { getAll: () => ALL, getAvailable: () => AVAILABLE },
    ui: {
      notify: (msg: string, level = "info") => notes.push({ msg, level }),
      select: async (_title: string, options: string[]) => {
        assert.ok(options.includes("hetzner/zai-org/GLM-5.3"));
        assert.ok(
          !options.includes("anthropic/claude-haiku-5-5"),
          "no-credential models hidden",
        );
        return selectAnswer;
      },
    },
  };
  extension(pi as never);
  return {
    notes,
    start: () => handlers.session_start!({}, ctx),
    run: (args: string) => command!.handler(args, ctx),
  };
}

describe("extension", () => {
  beforeEach(freshAgentDir);

  it("warns at session start when the searcher model no longer exists", async () => {
    writeFileSync(
      configPath(),
      JSON.stringify({ searcher_model: "scaleway/glm-4.6" }),
    );
    const p = fakePi();
    await p.start();
    assert.ok(
      p.notes.some(
        (n) => n.level === "warning" && /does not exist/.test(n.msg),
      ),
    );
  });

  it("stays quiet when the model resolves", async () => {
    writeFileSync(
      configPath(),
      JSON.stringify({ searcher_model: "scaleway/glm-5.3" }),
    );
    const p = fakePi();
    await p.start();
    assert.deepEqual(p.notes, []);
  });

  it("sets the model from the picker and rewrites searcher.md", async () => {
    const p = fakePi("hetzner/zai-org/GLM-5.3");
    await p.start();
    await p.run("model");
    assert.equal(loadConfig().searcher_model, "hetzner/zai-org/GLM-5.3");
    assert.match(
      readFileSync(searcherPath("searcher"), "utf8"),
      /^model: hetzner\/zai-org\/GLM-5\.3$/m,
    );
  });

  it("refuses to save a model that does not exist", async () => {
    const p = fakePi();
    await p.run("model scaleway/glm-4.6");
    assert.equal(loadConfig().searcher_model, "");
    assert.ok(p.notes.some((n) => n.level === "error"));
  });

  it("goes back to inheriting the main model", async () => {
    writeFileSync(
      configPath(),
      JSON.stringify({ searcher_model: "scaleway/glm-5.3" }),
    );
    const p = fakePi();
    await p.start();
    await p.run("model inherit");
    assert.equal(loadConfig().searcher_model, "");
    assert.doesNotMatch(
      readFileSync(searcherPath("searcher"), "utf8"),
      /^model:/m,
    );
  });

  it("reports an unknown subcommand instead of showing the status", async () => {
    const p = fakePi();
    await p.run("modle");
    assert.equal(p.notes.length, 1);
    assert.equal(p.notes[0]!.level, "error");
    assert.match(p.notes[0]!.msg, /unknown subcommand "modle"/);
    assert.match(p.notes[0]!.msg, /usage:/);
    assert.equal(loadConfig().searcher_model, "");
  });

  it("shows the status for a bare call and for `status`", async () => {
    const p = fakePi();
    await p.run("");
    await p.run("status");
    assert.equal(p.notes.length, 2);
    assert.ok(
      p.notes.every((n) => n.level === "info" && /Blocked tools: /.test(n.msg)),
    );
  });
});
