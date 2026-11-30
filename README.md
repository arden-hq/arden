# Arden

The open-source personal agent: macOS desktop app, iPhone app, CLI, agent server, self-hosted relay and shared libraries.

## Get started

You need [Bun](https://bun.sh) 1.4.4+, [just](https://just.systems) and Node.js 26+ (Node 24.22.3+ for engine-only work).

```bash
just install
just build
```

Run the macOS desktop app:

```bash
just app            # or: just app built | just app test
```

Run the CLI:

```bash
just arden login
just arden "Say hello"
```

Run `just` to list every recipe. `just check` runs all typechecks, tests, CSS/compiler checks, lint, formatting, dead code and import checks across the repo (`just check-desktop` and `just check-engine` run each side independently).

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

## Docs

- [Desktop](apps/desktop/README.md)
- [CLI](apps/cli/README.md)
- [Server](apps/server/README.md)
- [Agent loop](libs/loop/README.md)
- [API protocol](libs/protocol/README.md)
- [Contributing](CONTRIBUTING.md)
- [Agent rules](AGENTS.md)

Licensed under [Apache-2.0](LICENSE).
