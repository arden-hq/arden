# Arden

Arden is an open-source personal AI assistant that runs locally on your Mac.

Give it a goal and it keeps working between conversations. It watches your inbox and calendar, runs research in the background, saves notes to a local Markdown wiki, and asks when a decision needs you. This repository holds the Mac app, iPhone companion, local server, CLI, and self-hosted relay.

**[Download for Apple Silicon](https://fromarden.com/download)** · [Build from source](#build-from-source)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/arden-product-dark.png">
  <img src="docs/media/arden-product-light.png" alt="Arden desktop app showing a Space chat with inline actions, Spaces sidebar, and Space panel with Memory, Rules, Tasks, Automations, and Chats">
</picture>

- Keep each project or area in its own Space with its own chats, instructions, and Memory. Tasks keep running across restarts until their completion criteria are met. Automations run on a schedule or when mail, calendar, or notifications change.
- Press <kbd>⌥</kbd><kbd>⌘</kbd> over any app or call to open Aside. It transcribes your mic and Mac audio on macOS 14.2+, sees your screen when attached, answers in place, and hands work off to Main with <kbd>⌘</kbd><kbd>↩</kbd>.
- Work across a built-in browser, live terminal, interactive UI blocks, native Mac apps, Google Workspace, and MCP. API keys go only to allowed hosts and stay out of tool output. On supported payment pages, Touch ID disconnects the agent from the tab before Arden enters your saved card and pays.
- Reply to chats, review work, and track running Tasks on your iPhone Lock Screen. Sync uses X25519 and ChaCha20-Poly1305 end-to-end encryption over a relay you can host on Bun or Cloudflare.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/arden-aside-dark.gif">
  <img src="docs/media/arden-aside-light.gif" alt="Aside transcribing both sides of a call live, answering why CI slowed down after ⌥⌘, and offering ⌘↩ to continue in Main">
</picture>

## Where it runs

The agent server listens on `127.0.0.1`. State lives in SQLite and memory lives in a local Markdown wiki.

Connect ChatGPT sign-in, OpenAI, Anthropic, Google Gemini, OpenRouter, local `llama.cpp`, or any OpenAI-compatible endpoint. Pick separate default models for chat, Aside, background Tasks, and helpers.

## Benchmarks

We ran Meta's unmodified `gaia2-cli` on GAIA2-mini across 160 tasks, 32 per split and 128 untimed, at pass@1. Arden, OpenClaw, and Hermes all used `gpt-6.2-sol` at medium effort with `claude-sonnet-4-6` as judge. See [benchmarks/README.md](benchmarks/README.md#gaia2-mini-results) for charts and per-split scores.

| Agent | Untimed | All tasks | Estimated cost / task | Prompt cache hit |
| --- | ---: | ---: | ---: | ---: |
| **Arden** | **82.0%** | **65.6%** | $0.046 | 81.0% |
| OpenClaw | 78.9% | 64.4% | $0.043 | 84.5% |
| Hermes | 79.7% | 63.8% | $0.056 | 72.3% |

## Build from source

Requires [Bun](https://bun.sh) 1.4.4+, [just](https://just.systems), and Node.js 26+.

```bash
just install
just build
just app
```

Run the CLI:

```bash
just arden login
just arden "Check why CI slowed down this week and open a Task to track the fix"
```

## Docs

[Desktop](apps/desktop/README.md) · [iPhone](apps/ios/README.md) · [CLI](apps/cli/README.md) · [Server](apps/server/README.md) · [Relay](apps/relay/README.md) · [Agent loop](libs/loop/README.md) · [Protocol](libs/protocol/README.md) · [Benchmarks](benchmarks/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Licensed under [Apache-2.0](LICENSE).
