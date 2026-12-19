/**
 * Offline end-to-end: a real Pi session using the registered provider against
 * a local OpenAI-compatible stub. Proves the package produces the requests we
 * intend (endpoint, auth, model ID, reasoning effort per thinking level). It
 * cannot prove Scaleway accepts them: that is what `pnpm smoke` is for, run
 * by hand with a real token.
 */

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
  type ExtensionAPI,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  createAgentSession,
} from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import provider, { PROVIDER_ID, baseUrl } from "./index";
import { MODELS } from "./models";

const TOKEN_ENV = "SCW_SECRET_KEY";
const BASE_URL = baseUrl(undefined);

interface Recorded {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

/** A Chat Completions stub that answers "pong" and records each request. */
function stub(requests: Recorded[]): Server {
  return createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests.push({
        path: req.url ?? "",
        authorization: req.headers.authorization,
        body: JSON.parse(raw) as Record<string, unknown>,
      });
      const chunk = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        chunk({
          id: "c",
          object: "chat.completion.chunk",
          choices: [
            { index: 0, delta: { role: "assistant", content: "pong" } },
          ],
        }),
      );
      res.write(
        chunk({
          id: "c",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 },
        }),
      );
      res.end("data: [DONE]\n\n");
    });
  });
}

describe(`${PROVIDER_ID} provider in a Pi session`, () => {
  const dir = mkdtempSync(join(tmpdir(), `${PROVIDER_ID}-provider-`));
  const requests: Recorded[] = [];
  const server = stub(requests);
  let stubUrl = "";
  const savedToken = process.env[TOKEN_ENV];

  before(async () => {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    // Keep the real path so the test also covers how the endpoint is joined.
    stubUrl = `http://127.0.0.1:${port}${new URL(BASE_URL).pathname}`;
    process.env[TOKEN_ENV] = "test-token";
  });
  after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env[TOKEN_ENV];
    else process.env[TOKEN_ENV] = savedToken;
  });

  async function session() {
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: false },
      retry: { enabled: false },
    });
    // Re-registering only baseUrl keeps the package's models and auth.
    const redirect = (pi: ExtensionAPI) =>
      pi.registerProvider(PROVIDER_ID, { baseUrl: stubUrl });
    const resourceLoader = new DefaultResourceLoader({
      cwd: dir,
      agentDir: join(dir, "agent"),
      settingsManager,
      extensionFactories: [provider, redirect],
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: "You are a test model.",
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd: dir,
      agentDir: join(dir, "agent"),
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(dir),
      noTools: "builtin",
    });
    return session;
  }

  it("registers every model with its metadata unchanged", async () => {
    const s = await session();
    for (const def of MODELS) {
      const model = s.modelRuntime.getModel(PROVIDER_ID, def.id);
      assert.ok(model, `${def.id} registered`);
      assert.equal(model.api, "openai-completions");
      assert.deepEqual(model.cost, def.cost);
      assert.equal(model.contextWindow, def.contextWindow);
    }
    s.dispose();
  });

  for (const def of MODELS) {
    it(`sends the right request for ${def.id} at every thinking level`, async () => {
      const s = await session();
      const model = s.modelRuntime.getModel(PROVIDER_ID, def.id);
      assert.ok(model);
      await s.setModel(model);
      for (const level of getSupportedThinkingLevels(model)) {
        s.setThinkingLevel(level);
        assert.equal(s.thinkingLevel, level, `${level} selectable`);
        requests.length = 0;
        await s.prompt("ping");
        const req = requests[0];
        assert.ok(req, `request sent at ${level}`);
        assert.equal(
          req.path,
          `${new URL(BASE_URL).pathname}/chat/completions`,
        );
        assert.equal(req.authorization, "Bearer test-token");
        assert.equal(req.body.model, def.id);
        assert.equal(req.body.stream, true);
        const map =
          "thinkingLevelMap" in def ? def.thinkingLevelMap : undefined;
        const mapped = map?.[level];
        const expected =
          typeof mapped === "string"
            ? mapped
            : level === "off"
              ? undefined
              : level;
        assert.equal(
          req.body.reasoning_effort,
          expected,
          `reasoning_effort at ${level}`,
        );
      }
      s.dispose();
    });
  }
});

describe("baseUrl", () => {
  it("uses the default project without SCW_PROJECT_ID", () => {
    assert.equal(baseUrl(undefined), "https://api.scaleway.ai/v1");
    assert.equal(baseUrl("  "), "https://api.scaleway.ai/v1");
  });

  it("scopes the endpoint to a project UUID", () => {
    assert.equal(
      baseUrl("0C1D2E3F-0000-4000-8000-000000000001"),
      "https://api.scaleway.ai/0c1d2e3f-0000-4000-8000-000000000001/v1",
    );
  });

  it("refuses anything else instead of splicing it into the URL", () => {
    for (const bad of ["my-project", "../v2", "a/b", "x@evil.example"]) {
      assert.throws(() => baseUrl(bad), /must be a project UUID/);
    }
  });
});
