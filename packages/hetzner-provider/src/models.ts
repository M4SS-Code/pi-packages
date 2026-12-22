/**
 * Hetzner Inference API models.
 *
 * Source: https://docs.hetzner.com/ai/inference-api/models/models-and-licences
 * (model list, API names, reasoning efforts). Prices are EUR per million
 * tokens, excluding VAT, from https://www.hetzner.com/ai/inference-api/.
 *
 * maxTokens follows the per-request output cap documented on Hetzner's
 * limits page: https://docs.hetzner.com/ai/inference-api/api-usage/limits/
 */

import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

/** The chat member of Pi's model config union (the type is not exported). */
type ChatModel = Extract<ProviderModelConfig, { reasoning: boolean }>;

export const MODELS: ChatModel[] = [
  {
    id: "zai-org/GLM-5.3",
    name: "GLM 5.3",
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: null,
      medium: null,
      xhigh: null,
      max: "max",
    },
    input: ["text"],
    contextWindow: 1048576,
    maxTokens: 65536,
    cost: { input: 0.63, output: 2.52, cacheRead: 0.158, cacheWrite: 0 },
  },
  {
    id: "zai-org/GLM-5.3-Flash",
    name: "GLM 5.3 Flash",
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: null,
      medium: null,
      xhigh: null,
      max: "max",
    },
    input: ["text", "image"],
    contextWindow: 1048576,
    maxTokens: 65536,
    cost: { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0 },
  },
  {
    id: "Aleph-Alpha/Bienenelfe-1",
    name: "Bienenelfe 1",
    reasoning: true,
    thinkingLevelMap: {
      off: "none",
      minimal: "minimal",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    },
    input: ["text"],
    contextWindow: 262144,
    maxTokens: 65536,
    cost: { input: 0.07, output: 0.28, cacheRead: 0.018, cacheWrite: 0 },
  },
  {
    id: "Qwen/Qwen4-35B-A3B",
    name: "Qwen4 35B",
    reasoning: true,
    thinkingLevelMap: {
      off: "none",
      minimal: null,
      medium: null,
      xhigh: "xhigh",
      max: null,
    },
    input: ["text", "image"],
    contextWindow: 1048576,
    maxTokens: 65536,
    cost: { input: 0.055, output: 0.33, cacheRead: 0.01, cacheWrite: 0 },
  },
];
