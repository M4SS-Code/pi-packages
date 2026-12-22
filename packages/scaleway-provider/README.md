# @m4ss/pi-provider-scaleway

Adds Scaleway's
[Generative APIs](https://www.scaleway.com/en/generative-apis/) to Pi as the
`scaleway` provider. The API is OpenAI-compatible and runs in Scaleway's EU
data centers.

Unlike Pi's built-in providers, whose model lists Pi refreshes from pi.dev at
runtime, this package fetches nothing: Pi talks only to `api.scaleway.ai` for
these models. New models, and changes to existing ones such as prices or limits,
arrive only with a package update (`pi update --extensions`).

## Install

```bash
pi install npm:@m4ss/pi-provider-scaleway
```

Export an API secret key:

```bash
export SCW_SECRET_KEY=...
export SCW_PROJECT_ID=...   # only if the key is scoped to a project
```

A key scoped to a project only works with that project's ID in
`SCW_PROJECT_ID`, a UUID (Pi reports an error at startup for anything else).
Without it, requests go to your default project. Then pick a model with
`/model` or `pi --model scaleway/glm-5.3`.

## Models

| Model                      | Name                | Images | Context |
| -------------------------- | ------------------- | ------ | ------- |
| `glm-5.3`                  | GLM 5.3             | no     | 256K    |
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash | yes    | 256K    |
| `qwen3.8-27b`              | Qwen 3.8 27B        | yes    | 256K    |

> [!WARNING]
> Scaleway has no prompt caching for GLM 5.3. Every request bills the whole
> conversation at the full input price, and an agent loop resends it on every
> turn: at a 100K-token context, each step costs about €0.18 in input alone, so
> a 20-step task spends €3.60 before output. Prefer the other models for long
> sessions.

## Adjusting models

The model list is hardcoded in the package. A model Scaleway adds, or a change
to an existing one, reaches Pi only when the package is updated
(`pi update --extensions`); adding a `scaleway` model to
`~/.pi/agent/models.json` has no effect. To change a model the package ships,
use `modelOverrides` in `models.json`, as
[Pi's docs](https://docs.pi.dev/latest/models-configuration#model-overrides)
describe.

## Testing

`pnpm test` runs a real Pi session against a local stub and checks the request
for every model and thinking level. It needs no key and runs in CI.

`pnpm smoke` checks the real API with your key: every thinking level, usage and
cost, a tool call with a follow-up turn, and image input. Run it by hand after
changing the model list:

```bash
SCW_SECRET_KEY=... SCW_PROJECT_ID=... pnpm smoke [model-id ...]
```

## Disclaimer

This is an unofficial package. It is not affiliated with, endorsed by, or
supported by Scaleway.

## License

MIT
