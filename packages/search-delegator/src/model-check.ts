/**
 * Checks `searcher_model` against Pi's model registry with pi-subagents'
 * exact-match rules for the `model:` line of searcher.md: an optional
 * `:<thinking>` suffix, then `provider/id`, then a bare ID that only one
 * provider offers. pi-subagents is more lenient (it prefers the session's
 * provider for a bare ID and accepts near spellings), so this may flag a name
 * it would still resolve, never the reverse.
 */

const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export interface KnownModel {
  provider: string;
  id: string;
}

export type ModelCheck =
  | { status: "inherit" }
  | { status: "ok"; model: KnownModel }
  | { status: "no-auth"; model: KnownModel }
  | { status: "unknown" }
  | { status: "ambiguous"; providers: string[] };

export function stripThinking(spec: string): string {
  const colon = spec.lastIndexOf(":");
  return colon !== -1 && THINKING_LEVELS.includes(spec.slice(colon + 1))
    ? spec.slice(0, colon)
    : spec;
}

/**
 * @param all       every registered model (`modelRegistry.getAll()`)
 * @param available models whose provider has credentials (`getAvailable()`)
 */
export function checkModel(
  spec: string,
  all: readonly KnownModel[],
  available: readonly KnownModel[],
): ModelCheck {
  const base = stripThinking(spec.trim());
  if (!base) return { status: "inherit" };
  const full = (m: KnownModel) => `${m.provider}/${m.id}`;
  let matches = all.filter((m) => full(m) === base);
  if (matches.length === 0) matches = all.filter((m) => m.id === base);
  if (matches.length === 0) return { status: "unknown" };
  if (matches.length > 1) {
    return { status: "ambiguous", providers: matches.map((m) => m.provider) };
  }
  const model = matches[0]!;
  const usable = available.some(
    (m) => m.provider === model.provider && m.id === model.id,
  );
  return usable ? { status: "ok", model } : { status: "no-auth", model };
}

/** One line for the user, or undefined when nothing needs their attention. */
export function describeProblem(
  spec: string,
  check: ModelCheck,
): string | undefined {
  switch (check.status) {
    case "inherit":
    case "ok":
      return undefined;
    case "no-auth":
      return `searcher model "${spec}" has no credentials configured`;
    case "unknown":
      return `searcher model "${spec}" does not exist (removed or renamed?)`;
    case "ambiguous":
      return `searcher model "${spec}" is offered by ${check.providers.join(", ")}; use provider/id`;
  }
}
