/**
 * pi-provider-scaleway
 *
 * Registers Scaleway's OpenAI-compatible Generative APIs as the `scaleway`
 * provider. Everything is static: the endpoint and model list below are the
 * whole package. Nothing is fetched at runtime, so the only host Pi talks to
 * for these models is api.scaleway.ai.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MODELS } from "./models";

export const PROVIDER_ID = "scaleway";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Scaleway scopes the endpoint to a project through the URL path. Pi does not
 * expand `$VAR` in `baseUrl` (only in `apiKey` and headers), so the project ID
 * is read here. Anything that is not a UUID is rejected rather than spliced
 * into the URL; without a project ID, requests go to the default project.
 */
export function baseUrl(projectId: string | undefined): string {
  const id = projectId?.trim();
  if (!id) return "https://api.scaleway.ai/v1";
  if (!UUID.test(id)) {
    throw new Error(
      `pi-provider-scaleway: SCW_PROJECT_ID must be a project UUID, got "${id}"`,
    );
  }
  return `https://api.scaleway.ai/${id.toLowerCase()}/v1`;
}

export default function (pi: ExtensionAPI) {
  pi.registerProvider(PROVIDER_ID, {
    name: "Scaleway",
    baseUrl: baseUrl(process.env.SCW_PROJECT_ID),
    api: "openai-completions",
    apiKey: "$SCW_SECRET_KEY",
    models: MODELS,
  });
}
