# Contributing

Thanks for helping. Bug reports, fixes and small improvements are welcome. For larger features or architectural changes, open an issue first so we can align before you spend time on a pull request. Unsolicited large feature PRs may be closed without review.

## Setup

You need Bun 1.4.4+, Node 26+ (Node 24.22.3+ for engine-only work), and `just`.

```bash
just install
just build
just check    # typecheck, lint, format, dead code, import rules, tests
```

## Layout

| Path | What it is |
| --- | --- |
| `apps/desktop` | Electron macOS desktop app |
| `apps/ios` | SwiftUI iPhone app |
| `apps/server` | Local agent server (`@arden-hq/server`) |
| `apps/cli` | Terminal client (`@arden-hq/cli`) |
| `apps/relay` | Self-hosted relay for iPhone sync |
| `libs/*` | Shared packages (`@arden-hq/loop`, `@arden-hq/protocol`, `@arden-hq/std`, and more) |
| `docs` | Copy rules, release process and release notes |
| `.agents/skills` | Agent skills (TS style, app verification, migrations, tools, providers, UI) |
| `tooling` | Lint, CSS, drive, config and release scripts |

## Rules

- `AGENTS.md` lists the rules for code in this repo. They apply to people and coding agents alike.
- TypeScript follows `.agents/skills/ts-style/SKILL.md`.
- A database change is a new numbered migration. Never edit a released one.
- Add a test only for logic that matters: security, permissions, storage and data loss, wire contracts, or a real bug you fixed.
- `just check` (or `just check-desktop` / `just check-engine` for your scope) must pass before you open a pull request. CI runs it too, plus a secrets scan.

## Pull requests

Keep one change per pull request, and say in the description what changes and why. By sending a pull request you agree that your work is licensed under the Apache License 2.0, like the rest of this repo.

## Security

Report security problems privately. See `SECURITY.md`.
