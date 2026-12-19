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

## License

Each package is licensed under MIT. See the `LICENSE` file in each package.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
