# @m4ss/pi-context-fold

A long coding session fills the context window, and cost and latency
grow with it. This package lets the model fold finished tool activity
into short summaries while keeping user and assistant prose verbatim,
and restore any fold when the details matter again. Nothing is deleted:
Pi keeps every original message; a fold only changes what the model
sees.

## Why fold

- **Quality degrades as context fills.** Performance decays as input
  grows even on trivial tasks; Chroma's [context-rot
  study](https://www.trychroma.com/research/context-rot) measured
  degradation well inside advertised windows.
- **Cost scales with context size.** Each request resends everything
  before it — prompt caching lowers the rate but not the scaling —
  so unfolded, the bill grows every turn; folding clears accumulated
  tool output so requests stay much smaller. [What folding
  saves](#what-folding-saves) has the numbers.
- **More concurrency on self-hosted inference.** Where a server is
  constrained on vRAM, maximum concurrency is roughly the KV cache
  budget divided by tokens per request ([vLLM
  docs](https://docs.vllm.ai/en/stable/serving/parallelism_scaling/)):
  shorter requests let the same GPU serve more sessions.

## What folding saves

Tool output is the bulk of most coding turns. Unfolded, all of it stays
in context and is resent on every request until compaction fires near
the end of the window. Folding clears finished tool activity along the
way and leaves the prose and short summaries behind, so context grows
at the pace of the conversation rather than every file read and command
output.

The scenario: a 1M window (10K base prompt); each turn adds 10K tokens
— 8K of tool activity and 2K of prose — and sends one request that
resends the whole context. Unfolded, context climbs until Pi's
compaction kicks in at ~984K (the window minus the 16K reserve) and
summarizes it back down to ~30K. Folded, once context would pass 400K
(the nudge's absolute threshold, ahead of the 50% mark on a 1M window)
and ~20K of removable tool output has built up, folding replaces that
tool output with a ~1K summary while keeping all prose. Price uses
Hetzner's GLM 5.3 Flash cache-read rate, €0.025/M (November 2026 list,
excl. VAT). Real sessions grow unevenly and fold at pauses.

| Turns | Context, unfolded | Context, folded | Tokens, unfolded | Tokens, folded | Price, unfolded | Price, folded | Cost ratio |
| :---- | ----------------: | --------------: | ---------------: | -------------: | --------------: | ------------: | ---------: |
| 10    |             ~110K |           ~110K |           ~0.65M |         ~0.65M |          ~€0.02 |        ~€0.02 |         1× |
| 25    |             ~260K |           ~260K |            ~3.5M |          ~3.5M |          ~€0.09 |        ~€0.09 |         1× |
| 50    |             ~510K |           ~190K |           ~13.3M |          ~9.7M |          ~€0.33 |        ~€0.24 |      ~1.4× |
| 100   |              ~50K |           ~245K |           ~48.6M |         ~23.6M |          ~€1.22 |        ~€0.59 |      ~2.1× |
| 180   |             ~850K |           ~395K |             ~85M |           ~51M |          ~€2.13 |        ~€1.28 |      ~1.7× |
| 200   |              ~90K |           ~435K |           ~97.4M |         ~59.5M |          ~€2.44 |        ~€1.49 |      ~1.6× |

By turn 200, the unfolded session has hit the ceiling and compacted
twice; the folded session still holds the entire conversation verbatim
in under half the window, at ~1.6× lower cost.

## Fold vs. compaction

Pi's compaction stays on as a safety net; folding is the earlier move:

- **Timing.** Compaction fires as the window overflows, after quality
  has degraded; the nudge invites folding at 50% usage or 400K tokens,
  whichever comes first, well before that.
- **Scope.** Folding removes only tool calls, their results, and
  thinking — user and assistant prose stays verbatim, so requests,
  constraints, and decisions are never summarized away. Once prose
  alone fills the window, compaction takes over.
- **Control.** The model picks the range at a natural pause and writes
  the summary itself; compaction runs automatically and summarizes in
  one pass.
- **Reversibility.** `unfold` restores a fold's exact originals;
  compaction leaves the model only its summary of the dropped part.

## How it works

- The model calls `fold(from, to, summary)` to fold the messages after
  `from`, through `to`; `from` must be a user message and stays visible.
  `unfold(id)` restores them. User and tool messages carry stable refs
  (`[m12]`).
- User and assistant prose in the range stays verbatim; only tool calls,
  their results, and thinking are removed, and the summary describes
  what was removed. Replies that had only tool calls become one-line
  placeholders naming the tools.
- Ranges are validated before anything is written: tool calls stay with
  their results, the latest request, everything after it, and the 8
  newest messages are protected, folds cannot overlap an existing fold
  (unfold it first to fold a wider span), and the fold must save tokens.
- Folds are Pi `context_edit` entries written at turn end: history, the
  TUI, and exports keep every message; folds follow `/tree` and forks
  and survive restarts.
- The nudge lists candidate ranges and their estimated savings once ~20K
  tokens of new removable content have built up past the ranges the last
  one listed; it is sent with one request only, never kept in history,
  and the model may decline. Each nudge is recorded in the session, so
  it too follows `/tree` and forks and survives restarts.
- A fold reaches the model as a summary in an assistant message, with
  the range's prose kept intact:

  ```
  [m5] Now do Y
  [fold f1: m5 to m11 — tool calls, their results, and thinking removed (~4.3K tokens); the prose below stays verbatim. unfold("f1") restores the originals.]

  Did Y: lookup c2 succeeded; config lives in src/config.ts:40; nothing left to do.
  Y is done.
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
