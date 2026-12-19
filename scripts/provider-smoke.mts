/**
 * Live smoke test for a provider package, run by hand with a real API key
 * (never in CI). From the package directory:
 *
 *     HETZNER_INFERENCE_TOKEN=... pnpm smoke
 *     SCW_SECRET_KEY=... SCW_PROJECT_ID=... pnpm smoke [model-id ...]
 *
 * It drives the `pi` on your PATH (override with PI_BIN) with only this
 * package loaded (-ne -e), a throwaway agent dir with retries off, and
 * PI_OFFLINE=1, so your own models.json, extensions and sessions play no
 * part. For each model:
 *
 * - every thinking level Pi offers answers without an error
 * - usage and cost come back (cost > 0 means the price table is wired up)
 * - a tool call, its result, and a follow-up turn all work at the highest
 *   and lowest thinking levels the model offers (the step where
 *   reasoning-content and tool-history quirks show)
 * - image-input models read a small image
 *
 * Each model takes 5 to 15 requests: one per thinking level, at least three
 * per tool check, and one for the image.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
const LEVELS: Level[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

interface ModelDef {
  id: string;
  reasoning?: boolean;
  input: string[];
  thinkingLevelMap?: Partial<Record<Level, string | null>>;
}

interface Block {
  type: string;
  text?: string;
  name?: string;
}
interface AssistantMessage {
  role: "assistant";
  content: Block[];
  stopReason: string;
  errorMessage?: string;
  usage?: { input: number; output: number; cost?: { total: number } };
}

/** The levels Pi lets you pick for a model (same rule as Pi's own). */
function levelsFor(m: ModelDef): Level[] {
  if (!m.reasoning) return ["off"];
  return LEVELS.filter((level) => {
    const mapped = m.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return typeof mapped === "string";
    return true;
  });
}

/** A 16x16 solid red PNG, built here so the script ships no binary fixture. */
function redPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const size = 16;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.alloc(size * 3, Buffer.from([255, 0, 0])),
  ]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const pkgDir = process.cwd();
const providerId = process.argv[2];
const only = new Set(process.argv.slice(3));
if (!providerId) {
  console.error("usage: provider-smoke.mts <provider-id> [model-id ...]");
  process.exit(2);
}

const { MODELS } = (await import(join(pkgDir, "src/models.ts"))) as {
  MODELS: ModelDef[];
};
const work = mkdtempSync(join(tmpdir(), "pi-provider-smoke-"));
const nonce = `smoke-${Math.random().toString(36).slice(2, 10)}`;
writeFileSync(join(work, "nonce.txt"), `${nonce}\n`);
writeFileSync(join(work, "red.png"), redPng());
// Report a failing request at once instead of retrying it.
mkdirSync(join(work, "agent"));
writeFileSync(
  join(work, "agent/settings.json"),
  JSON.stringify({ retry: { enabled: false } }),
);

/** Run one pi invocation and return the assistant messages it produced. */
function pi(model: string, level: Level, args: string[]): AssistantMessage[] {
  const run = spawnSync(
    process.env.PI_BIN ?? "pi",
    [
      "-ne",
      "-e",
      resolve(pkgDir, "src/index.ts"),
      "--mode",
      "json",
      "--no-session",
      "--model",
      `${providerId}/${model}`,
      "--thinking",
      level,
      ...args,
    ],
    {
      cwd: work,
      encoding: "utf8",
      timeout: 180_000,
      env: {
        ...process.env,
        PI_OFFLINE: "1",
        PI_CODING_AGENT_DIR: join(work, "agent"),
      },
    },
  );
  if (run.error) throw run.error;
  const messages: AssistantMessage[] = [];
  for (const line of run.stdout.split("\n")) {
    if (!line.trim()) continue;
    const event = JSON.parse(line) as {
      type: string;
      message?: { role?: string };
    };
    if (event.type === "message_end" && event.message?.role === "assistant") {
      messages.push(event.message as AssistantMessage);
    }
  }
  if (messages.length === 0) {
    throw new Error(
      `no reply (exit ${run.status}): ${run.stderr.trim().slice(-500)}`,
    );
  }
  return messages;
}

const text = (m: AssistantMessage) =>
  m.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

function assertOk(messages: AssistantMessage[]): AssistantMessage {
  for (const m of messages) {
    if (m.stopReason === "error" || m.stopReason === "aborted") {
      throw new Error(m.errorMessage ?? m.stopReason);
    }
  }
  return messages.at(-1)!;
}

let failures = 0;
let totalCost = 0;
function check(label: string, fn: () => string) {
  try {
    const note = fn();
    console.log(`  PASS  ${label}${note ? `  (${note})` : ""}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${label}: ${(err as Error).message}`);
  }
}
const spent = (ms: AssistantMessage[]) => {
  const cost = ms.reduce((sum, m) => sum + (m.usage?.cost?.total ?? 0), 0);
  totalCost += cost;
  return cost;
};

for (const model of MODELS) {
  if (only.size && !only.has(model.id)) continue;
  console.log(`\n${providerId}/${model.id}`);
  const levels = levelsFor(model);

  for (const level of levels) {
    check(`thinking ${level}`, () => {
      const ms = pi(model.id, level, ["Reply with exactly the word OK."]);
      const last = assertOk(ms);
      if (!/\bok\b/i.test(text(last)))
        throw new Error(`answer: ${text(last).slice(0, 80)}`);
      const usage = last.usage;
      if (!usage || usage.input <= 0 || usage.output <= 0)
        throw new Error("no usage reported");
      const cost = spent(ms);
      if (cost <= 0) throw new Error("cost is 0: check the price table");
      return `${usage.input} in / ${usage.output} out`;
    });
  }

  // Reasoning on (if the model has it) and off, since providers that need
  // reasoning content echoed back only fail once a tool turn is replayed.
  const toolLevels = [
    ...new Set([levels.includes("high") ? "high" : levels.at(-1)!, levels[0]!]),
  ];
  for (const level of toolLevels) {
    check(`tool call + follow-up turn, thinking ${level}`, () => {
      const ms = pi(model.id, level, [
        "--tools",
        "read",
        "Use the read tool on nonce.txt, then reply with only its contents.",
        "Repeat the file contents once more, and nothing else.",
      ]);
      assertOk(ms);
      spent(ms);
      if (
        !ms.some((m) =>
          m.content.some((b) => b.type === "toolCall" && b.name === "read"),
        )
      ) {
        throw new Error("model never called read");
      }
      const replies = ms.filter((m) => m.stopReason === "stop").map(text);
      if (replies.length < 2 || !replies.every((r) => r.includes(nonce))) {
        throw new Error(`replies: ${JSON.stringify(replies).slice(0, 160)}`);
      }
      return "";
    });
  }

  if (model.input.includes("image")) {
    check("image input", () => {
      const ms = pi(model.id, levels[0]!, [
        "@red.png",
        "What single colour fills this image? Answer with one word.",
      ]);
      const last = assertOk(ms);
      spent(ms);
      if (!/red/i.test(text(last)))
        throw new Error(`answer: ${text(last).slice(0, 80)}`);
      return "";
    });
  }
}

rmSync(work, { recursive: true, force: true });
console.log(
  `\n${failures ? `${failures} check(s) failed` : "all checks passed"}; cost ≈ ${totalCost.toFixed(4)}`,
);
process.exit(failures ? 1 : 0);
