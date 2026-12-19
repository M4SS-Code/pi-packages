/**
 * pi-provider-hetzner
 *
 * Registers Hetzner's OpenAI-compatible Inference API as the `hetzner`
 * provider. Everything is static: the endpoint and model list below are the
 * whole package. Nothing is fetched at runtime, so the only host Pi talks to
 * for these models is inference.hetzner.com.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MODELS } from "./models";

export const PROVIDER_ID = "hetzner";
export const BASE_URL = "https://inference.hetzner.com/v1";

export default function (pi: ExtensionAPI) {
  pi.registerProvider(PROVIDER_ID, {
    name: "Hetzner",
    baseUrl: BASE_URL,
    api: "openai-completions",
    apiKey: "$HETZNER_INFERENCE_TOKEN",
    models: MODELS,
  });
}
