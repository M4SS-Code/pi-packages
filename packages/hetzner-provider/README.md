# @m4ss/pi-provider-hetzner

Adds Hetzner's [Inference API](https://www.hetzner.com/ai/inference-api/) to Pi
as the `hetzner` provider. The API is OpenAI-compatible and runs in Hetzner's
own EU data centers.

Unlike Pi's built-in providers, whose model lists Pi refreshes from pi.dev at
runtime, this package fetches nothing: Pi talks only to `inference.hetzner.com`
for these models. New models, and changes to existing ones such as prices or
limits, arrive only with a package update (`pi update --extensions`).

## Install

```bash
pi install npm:@m4ss/pi-provider-hetzner
```

Create an Inference Token in the
[Hetzner Console](https://console.hetzner.com/create/inference-token) and
export it:

```bash
export HETZNER_INFERENCE_TOKEN=...
```

Then pick a model with `/model` or `pi --model hetzner/zai-org/GLM-5.3`.

## Models

| Model                      | Name          | Images | Context |
| -------------------------- | ------------- | ------ | ------- |
| `zai-org/GLM-5.3`          | GLM 5.3       | no     | 1M      |
| `zai-org/GLM-5.3-Flash`    | GLM 5.3 Flash | yes    | 1M      |
| `Aleph-Alpha/Bienenelfe-1` | Bienenelfe 1  | no     | 256K    |
| `Qwen/Qwen4-35B-A3B`       | Qwen4 35B     | yes    | 1M      |

## Adjusting models

The model list is hardcoded in the package. A model Hetzner adds, or a change to
an existing one, reaches Pi only when the package is updated
(`pi update --extensions`); adding a `hetzner` model to
`~/.pi/agent/models.json` has no effect. To change a model the package ships,
use `modelOverrides` in `models.json`, as
[Pi's docs](https://docs.pi.dev/latest/models-configuration#model-overrides)
describe.

## Testing

`pnpm test` runs a real Pi session against a local stub and checks the request
for every model and thinking level. It needs no token and runs in CI.

`pnpm smoke` checks the real API with your token: every thinking level, usage
and cost, a tool call with a follow-up turn, and image input. Run it by hand
after changing the model list:

```bash
HETZNER_INFERENCE_TOKEN=... pnpm smoke [model-id ...]
```

## Disclaimer

This is an unofficial package. It is not affiliated with, endorsed by, or
supported by Hetzner.

## License

MIT
