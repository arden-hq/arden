# Arden repo split: layout

> **Decided and built 2026-11-07; replaces the submodule plan below.** Two
> ordinary repos side by side in `~/src/arden`: `engine/` (GitHub
> `arden-engine`, public, Apache-2.0) with `libs/*`, `apps/server-ts`,
> `apps/cli`, `apps/relay`; and `app/` (GitHub `arden-app`, private) with
> `apps/desktop`, `apps/ios`, `landing`. The app takes the engine packages as
> npm dependencies; until they are published it links the local engine
> (`just link` in the engine, `link:@arden/*` in the desktop). After each engine
> release, Renovate opens one PR in the app with the new version. Tests,
> ledgers, research and evals suites stayed in `~/src/ntrp`. Reasons:
> `repo-layout-research/README.md`. The rest of this file is the earlier plan,
> kept for its open questions.
>
> **2026-11-07, owner:** no npm publishing for now. The app links the local engine
> checkout (`just link` in the engine); the Renovate bump flow waits until the
> engine packages are published.

Source of the split: `~/src/ntrp`. This repo-split plan lives in arden-app; the scaffolds in `~/src/arden` hold no copied source.

## Layout

```
arden/       public, Apache-2.0, one "Initial commit"
arden-app/   private; engine/ = git submodule of arden
```

| Path in ntrp | Goes to |
|---|---|
| `libs/*`, `apps/server-ts`, `apps/cli` | public |
| `libs/evals/suites/` | private (see Q3) |
| `docs/`: user docs (`index`, `quickstart`, `concepts`, `configuration`, `guides`, `integrations`, `architecture`, `docs.json`, images, logo) | public |
| `docs/`: ledgers, research, releases, release notes, plans | private |
| `patches/effect@*.patch` | public |
| `patches/…rolling-number…` | private |
| `tooling/`: verify, lint, lint-plugin, owned-behaviors, tsc-ratchet, copy-words, told-tables, depcruise, clean-dist, baselines | public (engine-only versions) |
| `tooling/`: css-*, map*, release, laminar-*, layer-conflicts, tailwind-families | private |
| Root: `package.json`, `justfile`, `tsconfig*.json`, `knip.json`, `oxlint.config.ts`, `.dependency-cruiser*`, `.oxfmtrc.jsonc`, `vitest.config.mjs`, `bunfig.toml`, `AGENTS.md`, `LICENSE` | public (engine-only copy); private keeps its own copy pointing at `engine/` |
| `.github/`: `ci.yml`, `actions/setup` | public (new, engine only) |
| `.github/`: release, update-smoke, browser-engine workflows | private |
| `.claude/skills/ts-style` | public |
| other `.claude/skills/*`, `tasks/`, `plans/`, `benchmarks/`, `animation-plans/` | private |
| `apps/desktop`, `apps/ios`, `apps/relay`, `landing/` | private |
| `Library/Caches` (committed by mistake), `arden-laminar-fixture-*`, `apps/relay/.wrangler` | nowhere (`git rm`) |

## How bun workspaces resolve

Bun reads `workspaces`, `catalog`, `overrides`, `patchedDependencies` from the root `package.json` only. So the private root repeats them:

```json
"workspaces": { "packages": ["engine/libs/*", "engine/apps/cli", "engine/apps/server-ts", "apps/desktop", "apps/relay"], "catalog": {…same as engine…} }
```

One `bun install` at the private root links every `@arden/*` package, so the desktop imports `@arden/protocol` by name as today. Desktop `tsconfig` `paths` change from `../../libs/` to `../../engine/libs/`. A small check in `arden-app` should fail when catalog/overrides differ from `engine/package.json`.

## A change on both sides

1. Engine change: PR in `arden`, public CI (`just check`) passes, merge (rebase or merge-commit, not squash, so the SHA stays valid).
2. App change: in `arden-app`, update the submodule pointer and adapt the desktop in one commit.

If both are needed together: edit in `arden-app/engine` on a branch, push that branch to `arden`, commit the pointer on an app branch, open the engine PR, and after it merges re-point the app to the merged commit. A CI check in `arden-app` should fail if `engine` points at a commit not on `arden/main`.

## Open questions

- **Q1 `libs/answer-ui`:** recommend public. The server imports it; keeping it private would force `server-ts` private.
- **Q2 `libs/relay-protocol`:** recommend public. The server imports it; `apps/relay` and iOS depend on it, never the reverse.
- **Q3 `libs/evals`:** runner public (the CLI depends on it), suites private for now (767 files citing `tasks/`, persona "Timur", photos). Publish a small cleaned suite later.
- **Q4 docs site:** keep user docs in the public repo and publish from there. Release notes stay private.
- **Q5 `apps/relay`:** one engine test (`relay-connector.test.ts`) spawns `apps/relay`. Either make relay public (recommended; protocol is public) or move that test to `arden-app`.
- **License:** Apache-2.0 (owner decision). Replace the root `LICENSE` and the 7 `libs/*/LICENSE`, set `license` in every `package.json`, optionally add `NOTICE`.
- **Q6 `arden-app` history:** make it the existing private repo plus one commit that removes the engine and adds the submodule, so `tasks/` and history stay.

## Work before the first push

Public repo:
- [ ] Root `package.json`, `justfile`, `tooling/verify.mjs`, knip, depcruise, oxlint, oxfmt configs without `apps/desktop`/`relay`/`landing` (the prototype produces these; `just verify` passes on them).
- [ ] Keep a postinstall that makes node-pty's `spawn-helper` executable (otherwise the `terminal-store` test fails).
- [ ] Public CI: `.github/workflows/ci.yml` running `just check`, plus a gitleaks job.
- [ ] Trim `AGENTS.md`, write `README.md`; add `SECURITY.md`, `CONTRIBUTING.md`.
- [ ] `.gitleaks.toml` allowlist for the two false-positive families (`idempotency_key` in server tests, relay test vectors).
- [ ] Fix the date-dependent test `task-continuation.test.ts`.
- [ ] Run gitleaks on the final tree (installed, v8.30.1; prototype run: 44 hits, all false positives).

Review list, must not go public without a look:
- Owner name/persona: `LICENSE` (intended), "Timur" in `apps/server-ts/scripts/eval-lens/*`, fixtures `timur@example.com`.
- `esceptico/arden` links in `docs/quickstart.mdx`, `docs/docs.json`, `docs/github-app-setup.md`.
- `/Users/…` strings in 12 test files (check they are fake).
- Dummy `sk-…` key in `onboarding-tools.test.ts`.
- `docs/images/*.png` (desktop screenshots), `test/fixtures/read-binary/jev-1600x900.jpg`.
- `apps/server-ts/src/mcp/registry-index.json` (2.2 MB third-party data: license?).
- Never exported (untracked in ntrp): `relay.db`, `.env`, `.local`, `node_modules`, `dist`, `~/.arden`.

Private repo:
- [ ] Root configs pointing at `engine/` (the prototype only prefixes paths; lint, knip and format are not green yet).
- [ ] Desktop files that name engine paths (19 outside `src/`, `tests/`): tsconfig paths, `build-server.mjs`, `contracts/tools.mjs`, scripts, iOS `VectorTests.swift`.
- [ ] Workflows check out with `submodules: recursive`.
- [ ] `.gitmodules` URL → the GitHub URL.
