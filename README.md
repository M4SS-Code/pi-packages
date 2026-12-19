# Pi Packages

Custom extensions and skills for [pi](https://github.com/earendil-works/pi).

We built these for our own way of using Pi; we focus on keeping the model's context clean and giving it tools that do one thing well.

> Want to contribute? Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening issues or PRs.

## Packages

### Extensions

| Package                                            | Description                                                           |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| [`binary-file-guard`](packages/binary-file-guard/) | Block `read` from reading binary files                                |
| [`context-fold`](packages/context-fold/)           | Let the model fold finished work into summaries and restore it        |
| [`llms-txt`](packages/llms-txt/)                   | Fetch and cache `llms.txt` from domains that publish it (still rare)  |
| [`search-delegator`](packages/search-delegator/)   | Block web tools on the main model and delegate to a searcher subagent |
| [`staan-search`](packages/staan-search/)           | Staan AI European search tool for pi                                  |
| [`web-fetch`](packages/web-fetch/)                 | Fetch web pages and convert HTML to Markdown                          |

### Providers

| Package                                            | Description                   |
| -------------------------------------------------- | ----------------------------- |
| [`hetzner-provider`](packages/hetzner-provider/)   | Hetzner Inference API (EU)    |
| [`scaleway-provider`](packages/scaleway-provider/) | Scaleway Generative APIs (EU) |

### Skills

| Package                            | Description                                          |
| ---------------------------------- | ---------------------------------------------------- |
| [`pi-skills`](packages/pi-skills/) | Open-source Pi skills (`commit`, `repo-maintenance`) |

## Setup

The extensions need Pi 1.6 or later. Install each package with `pi install`:

```bash
# Extensions
pi install npm:@m4ss/pi-binary-file-guard
pi install npm:@m4ss/pi-context-fold
pi install npm:@m4ss/pi-llms-txt
pi install npm:@m4ss/pi-search-delegator
pi install npm:@m4ss/pi-staan-search
pi install npm:@m4ss/pi-web-fetch

# Providers
pi install npm:@m4ss/pi-provider-hetzner
pi install npm:@m4ss/pi-provider-scaleway

# Skills
pi install npm:@m4ss/pi-skills
```

The `search-delegator` package also requires `pi-subagents`:

```bash
pi install npm:pi-subagents
```

## Inference Providers We Use

We'd like Pi to support these providers directly (see the [Scaleway request](https://github.com/earendil-works/pi/issues/6165)), but that isn't planned for now, and they don't warrant a package of their own. Until then, configure them manually in your local `~/.pi/agent/models.json`.

### Hetzner

Hetzner's [Inference API](https://www.hetzner.com/ai/inference-api/) is OpenAI-compatible and runs in Hetzner's own EU data centers. Create an Inference Token in the [Hetzner Console](https://console.hetzner.com/create/inference-token) and export it as `HETZNER_INFERENCE_TOKEN`:

```json
{
  "providers": {
    "hetzner": {
      "baseUrl": "https://inference.hetzner.com/v1",
      "api": "openai-completions",
      "apiKey": "$HETZNER_INFERENCE_TOKEN",
      "models": [
        {
          "id": "zai-org/GLM-5.3",
          "name": "GLM 5.3",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": null,
            "minimal": null,
            "medium": null,
            "xhigh": null,
            "max": "max"
          },
          "contextWindow": 1048576,
          "maxTokens": 65536,
          "cost": {
            "input": 0.63,
            "output": 2.52,
            "cacheRead": 0.158,
            "cacheWrite": 0
          }
        },
        {
          "id": "zai-org/GLM-5.3-Flash",
          "name": "GLM 5.3 Flash",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": null,
            "minimal": null,
            "medium": null,
            "xhigh": null,
            "max": "max"
          },
          "input": ["text", "image"],
          "contextWindow": 1048576,
          "maxTokens": 65536,
          "cost": {
            "input": 0.1,
            "output": 0.4,
            "cacheRead": 0.025,
            "cacheWrite": 0
          }
        },
        {
          "id": "Aleph-Alpha/Kolibri-1",
          "name": "Kolibri 1",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": "none",
            "max": "max"
          },
          "contextWindow": 262144,
          "maxTokens": 65536,
          "cost": {
            "input": 0.07,
            "output": 0.28,
            "cacheRead": 0.018,
            "cacheWrite": 0
          }
        },
        {
          "id": "Qwen/Qwen4-35B-A3B",
          "name": "Qwen4 35B",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": "none",
            "minimal": null,
            "medium": null,
            "xhigh": "xhigh",
            "max": null
          },
          "input": ["text", "image"],
          "contextWindow": 1048576,
          "maxTokens": 65536,
          "cost": {
            "input": 0.055,
            "output": 0.33,
            "cacheRead": 0.01,
            "cacheWrite": 0
          }
        }
      ]
    }
  }
}
```

Add the models you need from [Hetzner's model list](https://docs.hetzner.com/ai/inference-api/models/models-and-licences).

### Scaleway

Export your Scaleway project ID as `SCW_PROJECT_ID` and an API secret key as `SCW_SECRET_KEY`:

```json
{
  "providers": {
    "scaleway": {
      "baseUrl": "https://api.scaleway.ai/$SCW_PROJECT_ID/v1",
      "api": "openai-completions",
      "apiKey": "$SCW_SECRET_KEY",
      "models": [
        {
          "id": "glm-5.3",
          "name": "GLM 5.3",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": "none",
            "minimal": null,
            "medium": null,
            "max": "max"
          },
          "contextWindow": 262144,
          "maxTokens": 24576,
          "cost": {
            "input": 1.8,
            "output": 5.5,
            "cacheRead": 0,
            "cacheWrite": 0
          }
        },
        {
          "id": "deepseek-v4.1-flash-1017",
          "name": "DeepSeek V4.1 Flash",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": "none",
            "minimal": null,
            "medium": null,
            "max": "max"
          },
          "input": ["text", "image"],
          "contextWindow": 262144,
          "maxTokens": 32768,
          "cost": {
            "input": 0.6,
            "output": 1.8,
            "cacheRead": 0.12,
            "cacheWrite": 0
          }
        },
        {
          "id": "qwen3.8-27b",
          "name": "Qwen 3.8 27B",
          "reasoning": true,
          "thinkingLevelMap": {
            "off": "none",
            "minimal": null,
            "high": null,
            "xhigh": "xhigh"
          },
          "input": ["text", "image"],
          "contextWindow": 262144,
          "maxTokens": 32768,
          "cost": {
            "input": 0.6,
            "output": 3.3,
            "cacheRead": 0.12,
            "cacheWrite": 0
          }
        }
      ]
    }
  }
}
```

Add the models you need from [Scaleway's supported models list](https://www.scaleway.com/en/docs/generative-apis/reference-content/supported-models/).

## License

Each package is licensed under MIT. See the `LICENSE` file in each package.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
