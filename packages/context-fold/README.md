# @m4ss/pi-context-fold

A long coding session fills the context window, and cost and latency
grow with it. This package lets the model fold finished work into short
summaries and restore any fold when the details matter again. Nothing
is deleted: Pi keeps every original message; a fold only changes what
the model sees.

## Why fold

- **Quality degrades as context fills.** Performance decays as input
  grows even on trivial tasks; Chroma's [context-rot
  study](https://www.trychroma.com/research/context-rot) measured
  degradation well inside advertised windows.
- **Cost scales with context size.** Each request resends everything
  before it — prompt caching lowers the rate but not the scaling —
  so unfolded, the bill grows every turn; folding holds the average
  request flat. [What folding saves](#what-folding-saves) has the
  numbers.
- **More concurrency on self-hosted inference.** Where a server is
  constrained on vRAM, maximum concurrency is roughly the KV cache
  budget divided by tokens per request ([vLLM
  docs](https://docs.vllm.ai/en/stable/serving/parallelism_scaling/)):
  folding keeps the average request short, so the same GPU can serve
  more sessions.

## What folding saves

Unfolded, context grows with each turn and the average request grows
with the session. Folding keeps context between a floor and a ceiling,
so the average request stays put however long the session runs.

The scenario: a 1M window; context grows 10K tokens per turn, each turn
a new user request answered with one model request that resends all of
it. Unfolded, context grows until Pi's compaction kicks in — at the
window minus the 16K reserve, ~984K — and is summarized back down.
Folded, the nudge drops context to 30K whenever it would pass 400K — its
absolute threshold, which on a 1M window comes before the 50% mark, well
ahead of compaction. Price uses Hetzner's GLM 5.3 Flash cache-read rate,
€0.025/M (November 2026 list, excl. VAT). Real sessions grow unevenly
and fold at pauses.

| Turns | Context, unfolded | Context, folded | Tokens, unfolded | Tokens, folded | Price, unfolded | Price, folded | Cost ratio |
| :---- | ----------------: | --------------: | ---------------: | -------------: | --------------: | ------------: | ---------: |
| 10    |             ~110K |           ~110K |           ~0.65M |         ~0.65M |          ~€0.02 |        ~€0.02 |         1× |
| 25    |             ~260K |           ~260K |            ~3.5M |          ~3.5M |          ~€0.09 |        ~€0.09 |         1× |
| 50    |             ~510K |           ~130K |           ~13.3M |          ~9.1M |          ~€0.33 |        ~€0.23 |      ~1.5× |
| 100   |              ~50K |           ~250K |           ~48.6M |         ~19.6M |          ~€1.22 |        ~€0.49 |      ~2.5× |
| 180   |             ~850K |           ~290K |             ~85M |           ~37M |          ~€2.13 |        ~€0.93 |      ~2.3× |
| 200   |              ~90K |           ~110K |           ~97.4M |         ~41.5M |          ~€2.44 |        ~€1.04 |      ~2.3× |

## Fold vs. compaction

Pi's compaction stays on as a safety net; folding is the earlier move:

- **Timing.** Compaction fires as the window overflows, after quality
  has degraded; the nudge invites folding at 50% usage or 400K tokens,
  whichever comes first, well before that.
- **Control.** The model picks the range at a natural pause and writes
  the summary itself; compaction runs automatically and summarizes in
  one pass.
- **Reversibility.** `unfold` restores a fold's exact originals;
  compaction leaves the model only its summary of the dropped part.

## How it works

- The model calls `fold(from, to, summary)` to replace the messages
  after `from`, through `to`, with its summary; `from` must be a user
  message and stays visible. Later user messages in the range are
  folded too, so the summary carries their requests and constraints.
  `unfold(id)` restores them. User and tool messages carry stable refs
  (`[m12]`).
- Ranges are validated before anything is written: tool calls stay with
  their results, the latest request, everything after it, and the 8
  newest messages are protected, and the summary must be smaller than
  the range.
- Folds are Pi `context_edit` entries written at turn end: history, the
  TUI, and exports keep every message; folds follow `/tree` and forks,
  survive restarts, and nest (restore outermost first).
- The nudge lists candidate ranges once ~20K tokens of new foldable
  content have built up past the ranges the last one listed; it is
  sent with one request only, never kept in history, and the model may
  decline. Each nudge is recorded in the session, so it too follows
  `/tree` and forks and survives restarts.
- A fold reaches the model as a summary in an assistant message:

  ```
  [m5] Now do Y
  [fold f1: m5 to m11, the 6 messages after m5 (~5400 tokens) folded into this summary. unfold("f1") restores them.]
  Did Y: lookup c2 succeeded; config lives in src/config.ts:40; nothing left to do.
  ```

## Trade-offs

- Folding rewrites earlier messages, so the provider's prompt cache is
  rebuilt from the fold point on; the nudge appears rarely enough that
  this seldom matters.
- The context hook always returns a changed message list (the ref tags),
  so Pi folds mid-conversation system messages into the leading one.
- Ref numbers have gaps where assistant replies sit. That's expected.
- Only finished requests fold: the latest request and the work after
  it stay, so a long run on a single prompt leaves context to Pi's
  compaction. A message sent while the model works starts a new
  request, and the work before it can fold.

## Install

```bash
pi install npm:@m4ss/pi-context-fold
```

Requires Pi 1.6 or later.

## License

MIT
