/**
 * Scaleway Generative APIs models.
 *
 * Source: https://www.scaleway.com/en/docs/generative-apis/model-capabilities/supported-models/
 * Prices are EUR per million tokens, excluding VAT, from
 * https://www.scaleway.com/en/pricing/model-as-a-service/ (Generative APIs,
 * Serverless).
 *
 * maxTokens is the supported-models page's per-model "Maximum output
 * (tokens)" for Serverless; the API rejects higher values with an error
 * naming the cap.
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

/** The chat member of Pi's model config union (the type is not exported). */
type ChatModel = Extract<ProviderModelConfig, { reasoning: boolean }>;

export const MODELS: ChatModel[] = [
  {
    // No prompt caching on Scaleway for GLM 5.3: every request pays full
    // input price.
    id: "glm-5.3",
    name: "GLM 5.3",
    reasoning: true,
    thinkingLevelMap: { off: "none", minimal: null, medium: null, max: "max" },
    input: ["text"],
    contextWindow: 262144,
    maxTokens: 24576,
    cost: { input: 1.8, output: 5.5, cacheRead: 0, cacheWrite: 0 },
  },
  {
    id: "deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash",
    reasoning: true,
    thinkingLevelMap: { off: "none", minimal: null, medium: null, max: "max" },
    input: ["text", "image"],
    contextWindow: 262144,
    maxTokens: 32768,
    cost: { input: 0.6, output: 1.8, cacheRead: 0.12, cacheWrite: 0 },
  },
  {
    id: "qwen3.8-27b",
    name: "Qwen 3.8 27B",
    reasoning: true,
    thinkingLevelMap: {
      off: "none",
      minimal: null,
      high: null,
      xhigh: "xhigh",
    },
    input: ["text", "image"],
    contextWindow: 262144,
    maxTokens: 32768,
    cost: { input: 0.6, output: 3.3, cacheRead: 0.12, cacheWrite: 0 },
  },
];
