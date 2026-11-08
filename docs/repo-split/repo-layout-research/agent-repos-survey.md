# How similar agent / devtool repos are built (research only, 2026-11-07)

Tags: [code] seen in repo files, [docs] official docs/blog, [inferred]. Local copies under ~/src/refs (commit dates in each entry; all about 2026-10-12..10-24, so about 2-3 weeks old). Remote repos read via `gh api repos/<r>/contents` on 2026-11-07 (root listings, workflow names, a few files). Nothing cloned.

## Per-project notes

### openai/codex (local, 2026-10-23)  Rust core + tiny npm shell
1. Root [code]: `codex-rs/` (Cargo workspace, ~130 entries: core, app-server, app-server-protocol, tui, exec, sandboxing, mcp...), `codex-cli/` (npm shim), `sdk/{typescript,python,python-runtime}`, `docs/`, `.github/`, `third_party/`, `tools/`, `patches/`, bazel + cargo + pnpm all at root. ~/src/refs/codex
2. Desktop [code]: the macOS/Windows Codex app is NOT in the repo. `codex-rs/cli/src/desktop_app/{mac,windows}.rs` only installs/opens it (download URL); `codex-rs/cli/src/main.rs` has an `App` subcommand; issue template `codex-app.yml` exists for it. Open engine = `codex app-server` (JSON-RPC 2.0 over stdio JSONL, experimental websocket) [docs] https://developers.openai.com/codex/app-server . Protocol crate `codex-rs/app-server-protocol` checks in generated TS + JSON schema (`schema/typescript`, `schema/json`) and `just write-app-server-schema` regenerates them [code]. README.md line 7 points users to the app page [code]. Docs name the VS Code extension as a client; no source I found says the desktop app uses app-server [docs, unverified].
3. Pkg [code]: pnpm workspace is only 3 JS pkgs (`@openai/codex`, `@openai/codex-sdk`, responses-api-proxy npm); version in package.json is `0.0.0-dev` (set at release). pnpm-workspace.yaml has supply-chain rules: `minimumReleaseAge: 10080`, `blockExoticSubdeps`, `strictDepBuilds`, `trustPolicy: no-downgrade`. Release = custom workflows (`rust-release.yml`, `r2-release.yml`, python-sdk-release); changelog = GitHub releases (CHANGELOG.md says so).
4. Hygiene [code]: AGENTS.md (root, many nested), SECURITY.md, NOTICE, LICENSE (Apache-2.0), `docs/CLA.md` + `cla.yml`, CODEOWNERS by crate team (`/codex-rs/core/ @openai/codex-core-agent-team`), 6 issue templates, `docs/contributing.md`: "We do not accept external code contributions or pull requests." (issues only).
5. CI [docs/code]: `.github/workflows/README.md` states the split: PR = bazel test+clippy + small cargo checks (fmt, shear, lint); `rust-ci-full` (full clippy/nextest matrix) runs post-merge on main. Also `blob-size-policy.yml`, `codespell`, `cargo-deny`.
6. Good: generated protocol schemas committed + drift-checked; PR-fast/post-merge-full CI split; blob-size policy against binary bloat. Cost: 130 crates need bazel+cargo double build files (BUILD.bazel everywhere) [inferred].

### anomalyco/opencode (local, undated checkout; v1.18.34)  Bun/TS/Effect, desktop in same repo
1. Root [code]: `packages/` (30: app, cli, client, codemode, console, core, desktop, docs, enterprise, llm, opencode, plugin, protocol, schema, sdk, sdk-next, server, session-ui, slack, tui, ui, web ...), `sdks/vscode`, `specs/`, `script/`, `infra/` + `sst.config.ts`, `nix/`, `github/`. Only `packages/` (no libs/apps split). ~/src/refs/opencode
2. Desktop [code]: `packages/desktop` (Electron, `electron-builder.config.ts`), `private: true`, same repo, same version 1.18.34 as engine. Public SDK is generated: `packages/sdk/openapi.json` -> `@opencode-ai/sdk`; AGENTS.md: "run `bun run generate` from `packages/client`. Do not edit `src/generated`".
3. Pkg [code]: bun workspaces + catalog (`workspaces.catalog` in root package.json), turbo 2.10.2 (`turbo.json`; corrected by review), no nx. Lockstep versions; release via `script/version.ts` + `publish.yml` (workflow_dispatch bump major/minor/patch, also builds on `dev` pushes). Published: `opencode-ai` (CLI), `@opencode-ai/sdk`, `@opencode-ai/plugin`; core/protocol/desktop are `private`.
4. Hygiene [code]: AGENTS.md with explicit dependency direction ("Schema -> Core and Protocol -> Server; Client never depends on Core or Server; sdk-next composes"), CONTRIBUTING.md ("any UI or core product feature must go through a design review"), SECURITY.md, CODEOWNERS (desktop/app owners), 3 issue templates + PR template, `.github/TEAM_MEMBERS`, translated READMEs (22 files in root).
5. CI [code]: `test.yml` on PR + push to dev, linux+windows matrix, cancel-in-progress; separate typecheck, nix-eval/nix-hashes, storybook, compliance-close, pr-standards workflows (~28).
6. Unusual: default branch is `dev` not main (AGENTS.md). Regret-shaped: 22 translated READMEs + STATS.md + screenshot clutter at root; 30 packages in one flat dir with several private ones.

### earendil-works/pi (local, 2026-10-24)  npm workspaces, lockstep
1. Root [code]: `packages/` (11: ai, agent, coding-agent, tui, mcp, codemode, durable, env, evals, telemetry, chord), `scripts/` (about 50 small `.mjs` checks), `.pi/`, biome, `tsconfig.base.json`, vitest.base.ts. ~/src/refs/pi
2. UI: TUI only (`packages/tui`); no desktop. Packages are layered libs (ai -> agent -> coding-agent).
3. Pkg [code]: plain npm workspaces, no turbo/nx; build is a hand-ordered `cd packages/x && npm run build` chain in root package.json. Lockstep version (`publish.mjs` throws if versions differ; `sync-versions.js`). All published as `@earendil-works/pi-*` (old name scope; `pi-ai`, `pi-tui`...). `check:pinned-deps`, `check:runtime-deps`, `check:ts-imports`, `check:entry-graphs`, `check:browser-smoke`, `npm-audit.yml`.
4. Hygiene [code]: AGENTS.md with explicit rules (no inline imports, erasable TS only, no `any`), CONTRIBUTING.md, SECURITY.md, per-package CHANGELOG.md with `[Unreleased]` + issue/PR links, `issue-gate.yml`, `pr-gate.yml`, `approve-contributor.yml`.
5. CI [code]: `ci.yml`, `preview-packages.yml`, `build-binaries.yml`, `env*.yml`, `nix.yml`.
6. Good: custom checks live in `scripts/*.mjs` each with its own `*.test.mjs` (same shape as our `tooling/`). Regret-shaped: manual build order chain in package.json grows with every package.

### google-gemini/gemini-cli (local, 2026-10-23)
1. Root [code]: `packages/` (7: cli, core, a2a-server, sdk, devtools, vscode-ide-companion, test-utils), `docs/` (large, with `sidebar.json`, `changelogs/`), `evals/`, `integration-tests/`, `memory-tests/`, `perf-tests/`, `schemas/`, `sea/`, `third_party/`, esbuild.config.js, Makefile, GEMINI.md, ROADMAP.md.
2. UI: terminal UI inside `packages/cli`; IDE companion extension in repo; no closed desktop.
3. Pkg [docs/code]: npm workspaces, esbuild, no turbo. Published `@google/gemini-cli`, `-core`, `-a2a-server` through Google "Wombat Dressing Room"; dev channel uses `@google-gemini/*` private registry (docs/releases.md). Release = about 12 workflows (`release-nightly`, `release-promote`, `release-patch-0..3`, `release-rollback`, `verify-release`).
4. Hygiene [code]: GEMINI.md, CONTRIBUTING.md, SECURITY.md, `.allstar/branch_protection.yaml`, CODEOWNERS (`* @google-gemini/gemini-cli-maintainers`, stricter for release-critical files), `NOTICES.txt` in packages, docs/releases.md.
5. CI [code]: about 50 workflows: ci, chained_e2e, evals nightly + PR (`eval-pr.yml`), `memory-nightly`, `perf-nightly`, `deflake`, `links`, `agent-session-drift-check.yml`.
6. Good: evals/perf/memory tests as first-class nightly jobs; promote/rollback as workflows. Cost: 50 workflows, heavy bot automation.

### mastra-ai/mastra (local, 2026-10-24)  huge pnpm + turbo + changesets
1. Root [code]: ~25 top-level group folders, each a family: `packages/` (30), `stores/` (33), `observability/` (16), `auth/` (11), `server-adapters/` (10), `deployers/`, `client-sdks/`, `integrations/`, `channels/`, `pubsub/`, `examples/` (12), `templates/` (30), `docs/`, `e2e-tests/`, `ee/`, `mastracode/`.
2. UI/desktop: `mastracode/{sdk,tui,factory,factory-ui}` same repo; studio UI in `packages/playground-ui` [inferred from turbo task name].
3. Pkg [code]: pnpm workspace with `catalog:`, turbo (`turbo.json`: build dependsOn ^build, lint inputs include root oxlint.config.ts), changesets (`.changeset/`, plus `sync_renovate-changesets.yml`), `npm-publish.yml`, `cron-alpha-publish.yml`, `backport-auto.yml`. Names `@mastra/*`.
4. Hygiene [code]: AGENTS.md says "use the most-specific AGENTS.md; for package work, read packages/<name>/AGENTS.md first", CLAUDE.md, `.claude/commands`, `.agents/skills`, DEVELOPMENT.md, CONTRIBUTING.md, CODE_OF_CONDUCT, CODEOWNERS, PR template, `.coderabbit.yaml`, LICENSE.md with mixed licensing: any directory named `ee/` is under `ee/LICENSE` (open-core split inside one repo).
5. CI [code]: ~35 workflows: `changed-test-gate`, `test-suite`, `lint`, `lint-docs`, `major-version-check`, e2e, `trigger-cloud-tests.yml` (calls a private repo).
6. Good: nested AGENTS.md; `ee/` directory-name license convention; one changeset file per PR with docs required for new packages.

### NousResearch/hermes-agent (local, undated)  Python core + TS UIs in same repo
1. Root [code]: Python packages flat at root (`agent/`, `gateway/`, `tools/`, `cron/`, `plugins/`, `hermes_cli/`...), `apps/{desktop,bootstrap-installer,shared}`, `ui-tui/` (Ink), `tui_gateway/` (Python JSON-RPC backend), `web/` (dashboard), `website/` (Docusaurus), `docker/`, `tests/`, uv + npm lock files at root.
2. Desktop [code]: `apps/desktop` is Electron, same repo; AGENTS.md says `tui_gateway` "also serves Desktop" (the open Python engine speaks JSON-RPC to the UI).
3. Pkg [code]: uv + npm; `stable-release.yml`, `canary-release.yml`; no changesets.
4. Hygiene [code]: AGENTS.md (with a repo map and a table of nested AGENTS.md per area, e.g. `apps/desktop/AGENTS.md`), nested desktop docs (`DESIGN.md`, `ENGINEERING.md`, `BUILDING.md`), CONTRIBUTING + SECURITY in several languages, `.coderabbit.yaml`, `.mailmap`.
5. CI [code]: about 50 workflows: desktop e2e, install e2e on macOS/Windows, `lockfile-diff`, `osv-scanner`, `supply-chain-audit`, `history-check`, `case-collision-check`.
6. Regret-shaped: flat root with about 30 `hermes_state_*.py` files and `hermes_constants_scratch.py` at root: the opposite of a clean layout.

### letta-ai/letta-code and letta (local, 2026-10-24 and 2026-09-10)
- `letta-code`: single package TS CLI (bun), `src/` flat with `headless-*.ts`, vendor/, `python/`, `.skills`, AI_POLICY.md (adapted from Ghostty), `contribution-guard.yml`, `release-cascade.yml`, `*-agent-watch.yml` (watches upstream agents). [code]
- `letta` (server): Python `letta/` + `tests/`; root has AI_POLICY, PRIVACY.md, TERMS.md, CITATION.cff. The open client talks to a server that can be cloud or local ("backend-switch", `managed-cloud-runtime.ts`) [code]. Unusual: AI disclosure rules in PR template and policy.

### github/copilot-sdk (local, 2026-10-22)  one repo, six language SDKs
- Root [code]: `nodejs/ python/ go/ dotnet/ java/ rust/ docs/ samples/ sdk-protocol-version.json` ({"version":3}); engine (Copilot CLI) is closed and bundled into Node/Python/.NET SDKs; Go/Java/Rust need a separate install. SDKs talk to "Copilot CLI (server mode)" over JSON-RPC (README.md). Closest model to a closed engine with open clients; note it is the reverse of ours (our engine is open).
- Good: a single integer protocol version file. Release-changelog via agentic workflow (`release-changelog.md`/`.lock.yml`).

### microsoft/agent-framework (local, 2026-10-12)
- Root [code]: `python/` (uv, 43 packages under `python/packages`), `dotnet/` (slnx, Directory.Packages.props, `global.json`), `go/`, `declarative-agents/`, `docs/`; separate `python/AGENTS.md`, `dotnet/AGENTS.md`, `PACKAGE_STATUS.md`, `CODING_STANDARD.md`, `AI_CONTRIBUTIONS.md`, `TRANSPARENCY_FAQ.md`, `.github/copilot-instructions.md`, merge-gatekeeper workflow, per-language CI (`python-*.yml`, `dotnet-*.yml`). Microsoft CLA via bot [inferred, not opened].
- Good: per-language folders so each toolchain owns its CI; `python-api-compatibility.yml` and `promote-shipped-apis.yml` guard public API.

### aaif-goose/goose (formerly block/goose) (gh api)
- Root [code]: `crates/` (15: goose, goose-agent, goose-cli, goose-sdk, goose-providers, goose-mcp...), `ui/` (own pnpm workspace: `desktop` (Electron Forge), `goose-acp`, `goose-acp-client`, `goose-binary/*`, `text`), `documentation/`, `evals/`, `services/`, `workflow_recipes/`, Justfile, `release-plz.toml`, `GOVERNANCE.md`, `MAINTAINERS.md`, `RELEASE.md`, `CUSTOM_DISTROS.md`. https://github.com/block/goose (cargo workspace says repository `aaif-goose/goose`, author "AAIF", i.e. moved to a foundation).
- Desktop: same repo, `ui/desktop` talks to the Rust binary over ACP (agent client protocol, crates pin `agent-client-protocol`); `ui/` has separate pnpm workspace from Cargo. 
- Release: release-plz for the SDK crates (`version_group = "gdk"`), plus branch-based release workflows (`minor-release`, `patch-release`, `create-release-branch`), `cargo-deny`, `cargo-machete`, `scorecard.yml`.
- Good: ui/ is a self-contained JS workspace beside a Rust workspace; `pnpm-workspace.yaml` comment documents WHY an override exists and names the test that enforces it (`radixSingleVersion.test.ts`). `MERGE_FIXES.md` is a committed working note ("Delete this file before the branch merges") [code]: clutter risk.

### zed-industries/zed (gh api)
- Root [code]: `crates/` (252 members, flat, snake_case names), `extensions/`, `assets/`, `docs/`, `legal/`, `script/`, `tooling/`, `ci/`, `nix/`, AGENTS.md + CLAUDE.md + GEMINI.md + `.rules` + `.agents`. `LICENSE-GPL` and `LICENSE-APACHE` at root and `LICENSE-GPL`/`LICENSE-AGPL` inside individual crates (e.g. `crates/zed/LICENSE-GPL`, `crates/collab/LICENSE-GPL`) [code]. Per-crate licensing is the pattern for mixed licensing.
- UI and engine in one repo (agent in `crates/agent`, `agent_servers`, `acp_thread`; ACP clients). No closed desktop.
- CI [code]: ~50 workflows incl. `run_tests`, `release`, `release_nightly`, `cherry_pick`, `compliance_check`, `danger.yml`, `zizmor.yml`, `actionlint.yml`; `.github/DISCUSSION_TEMPLATE`.
- Not found: a root CODEOWNERS (`.github/CODEOWNERS` returned 404 via gh api; I did not search other paths).

### continuedev/continue (gh api)
- Root [code]: `core/` (engine), `gui/` (React), `extensions/{vscode,intellij,cli}`, `packages/` (config-types, config-yaml, continue-sdk, fetch, llm-info, openai-adapters, terminal-security), `binary/`, `docs/`, `skills/`, `CLA.md`, `cla.yaml`. Plain npm; release split into per-package workflows (`release-llm-info`, `release-openai-adapters`, `release-config-yaml`, `stable-release`, `vscode-prerelease`). Core/gui are not workspaces packages but top-level dirs [inferred from root listing]. Regret-shaped: root has `.idea`, `manual-testing-sandbox`, `eval`, `sync`, `actions` (clutter).

### cline/cline (gh api)  rewritten into sdk + apps
- Root [code]: `sdk/packages/{shared,llms,agents,core,sdk,ui}` + `sdk/{ARCHITECTURE.md,CONTRIBUTING.md,examples,scripts}`, `apps/{cli,cline-hub,vscode,vscode-rollout,examples}`, `evals/cline-bench` as a git submodule (`.gitmodules`), bun workspaces, biome, husky. Closest layout to what we plan, in one repo: engine under `sdk/`, shells under `apps/`.
- `sdk/ARCHITECTURE.md` is the source of truth, with layer diagram (shared <- llms <- agents <- core <- host apps) and "Architectural constraints and why they exist" [code].
- Root scripts: `build:sdk`, `build:apps`, `check` runs biome + build + typecheck + `sdk/scripts/check-publish.ts`; release via `sdk/scripts/{version,release}.ts` (custom). Names `@cline/*` including `@cline/core`.

### vercel/ai (gh api)  85 packages
- Root [code]: `packages/` (85: ai, provider, provider-utils, ~50 providers, `harness-*` for 10 coding-agent harnesses incl. `harness-codex`, `harness-opencode`, `harness-pi`, `harness-cline`, `harness-claude-code`, `harness-acp`), `apps/docs`, `content/`, `architecture/`, `contributing/`, `examples/`, `skills/`, `tools/`, `.changeset`, turbo, pnpm, oxlint + oxfmt, `socket.yaml`, `.kodiak.toml`.
- CI [code]: ci, `verify-changesets.yml`, `backport.yml`, `ai-provider-api-changes.yml`, `tarballs.yml`, `release.yml`.
- Good: `architecture/` and `contributing/` folders for design docs; a changeset verifier workflow. Useful for us: a `harness-*` family shows a pattern for adapters to external agent protocols as separate packages.

### vercel/turborepo, shadcn-ui/ui, TanStack/query, Effect-TS/effect, biome, uv, bun, deno (gh api; each root listing only)
- turborepo [code]: Rust `crates/` + JS `packages/` (15) + `apps/docs`, `examples/`, `version.txt`, `RELEASE.md`, `.oxlintrc.json`/`.oxfmtrc.jsonc`, `lint-pr-title.yml`, `release-review-gate.yml`, `update-examples-on-release.yml`.
- shadcn/ui [code]: `apps/v4`, `packages/{shadcn,registry,helpers,tests}`, `templates/`, `skills/`, `.changeset`, turbo, `RELEASING.md`, `signed-commits.yml`, `monitor-registries.yml`, `validate-registries.yml`.
- TanStack/query [code]: `packages/` (29), `docs/`, `examples/`, `integrations/`, nx (`nx.json`), changesets, oxlint + oxfmt + knip (`knip.ts`, same trio we use), `AI_POLICY.md`, `.size-limit.json`, `zizmor.yml`.
- Effect-TS/effect [code]: v4 tree: `packages/{effect,platform/*,sql/*,ai/*,atom/*,tools/*,opentelemetry,vitest}` (family subfolders as workspace globs), `ai-docs/` -> `LLMS.md`, `MIGRATION.md`, `migration/`, `scratchpad/`, `.agents`, changesets, oxlint+dprint, `check` = `effect-tsgo tsrs -b`, `tsconfig.base/packages/tests.json`, `codegen` script per package, `changeset-publish --tag staging` then `npm-promote.yml`.
- biome [code]: Rust `crates/` + `packages/@biomejs`, changesets for JS side, `xtask/`, `justfile`, `GOVERNANCE.md`, `RELEASES.md`, `pull_request_title_lint.yaml`, per-area PR workflows.
- uv [code]: `crates/` (92), `docs/`, `scripts/`, `STYLE.md`, `BENCHMARKS.md`, `AGENTS.md`, `agents/`, `dist-workspace.toml` (cargo-dist), workflows split into `check-*` (fmt, lint, lock, docs, generated-files, zizmor, publish) + `ai-policy.yml`.
- bun [code]: `src/` (runtime), `packages/` (bun-types, bun-vscode ...), `test/`, `CLAUDE.md`, `AGENTS.md`, `REVIEW.md`, `.buildkite`.
- deno [code]: `cli/ ext/ libs/ runtime/ tests/ tools/ x/`, git submodules (`.gitmodules`), `CLAUDE.md`, `Releases.md`.

## Comparison table

| Repo | Folders | Pkg count | Desktop/UI location | PM + orchestrator | Release | npm names |
|---|---|---|---|---|---|---|
| codex | codex-rs, codex-cli, sdk | ~130 crates, 3 npm | Desktop closed, CLI launches it; TUI in repo | cargo+bazel, pnpm | custom workflows, GH releases | @openai/codex, @openai/codex-sdk |
| opencode | packages/* | 30 | desktop in repo (private pkg) | bun, turbo | custom lockstep script | opencode-ai, @opencode-ai/sdk, /plugin |
| pi | packages/* | 11 | TUI only | npm ws, none | custom lockstep | @earendil-works/pi-* |
| gemini-cli | packages/* | 7 | TUI in cli | npm ws, esbuild | custom nightly/promote/rollback | @google/gemini-cli(-core) |
| mastra | 25 family dirs | many (200+ est.) | in repo | pnpm+turbo | changesets | @mastra/* |
| hermes | flat py + apps/ | n/a | desktop in repo | uv+npm | custom | n/a |
| goose | crates, ui | 15 crates | desktop in repo (ACP) | cargo + pnpm | release-plz + branches | none seen |
| zed | crates, extensions | 252 | in repo | cargo | custom | n/a |
| cline | sdk/packages, apps | 6 sdk + apps | in repo | bun ws | custom scripts | @cline/* |
| vercel/ai | packages/* | 85 | n/a | pnpm+turbo | changesets | ai, @ai-sdk/* |
| effect | packages + family dirs | 8 groups | n/a | pnpm | changesets, staging tag | effect, @effect/* |
| TanStack query | packages | 29 | n/a | pnpm+nx | changesets | @tanstack/* |
| copilot-sdk | per language | 6 SDKs | closed engine | per language | custom | @github/copilot-sdk |

## Conventions most strong repos share
1. Root AGENTS.md (and often CLAUDE.md or GEMINI.md) plus nested per-package AGENTS.md; names the dependency direction (opencode, cline ARCHITECTURE.md, mastra, hermes, zed, bun, uv). [code]
2. One word for the packages dir: `packages/` (opencode, pi, gemini, mastra, ai, effect, TanStack, shadcn, cline `sdk/packages`); Rust uses `crates/`. `libs/` + `apps/` appears in few (we are in the minority). [code]
3. Engine and its UI shells live together; the closed-UI case is rare. Only Codex ships a closed desktop on an open engine, and the open part is an app-server with a generated, committed protocol schema. [code]
4. Public protocol/SDK is generated from one schema and the generated folder is "do not edit" (codex schema dirs, opencode client/openapi.json). [code]
5. Release: changesets (mastra, ai, effect, TanStack, shadcn, biome) or one custom lockstep script (opencode, pi, cline, gemini). release-plz only in Rust. Private packages are marked `private: true`. [code]
6. Custom checks as plain scripts with tests (pi `scripts/*.mjs`, cline `check-publish.ts`), a PR-title lint (opencode, turborepo, biome, cline), and a verify-changesets or publish check. [code]
7. Security/supply chain in CI: zizmor (zed, uv, TanStack), cargo-deny, osv-scanner, pnpm release-age rules (codex). [code]
8. AI-contribution policy file (letta, agent-framework, TanStack, uv's `ai-policy.yml`). [code]
9. Fast PR checks and a heavier post-merge/nightly job (codex README, gemini nightly evals/perf). [docs/code]

## Fit for Arden (inferred, not requested findings)
- Public repo `arden` with `libs/*` + `apps/*` is fine, but the field convention is `packages/`; renaming is optional, not needed [inferred].
- cline is the nearest live layout: engine under one folder, host apps under another, one ARCHITECTURE.md as truth, a `check-publish` script. Our submodule split is not used by any of these repos, which keep engine and UI in one repo; Codex is the only closed-app-over-open-engine and keeps the app out of the repo entirely [inferred from the listing above].
- Codex's committed generated protocol schema is the thing the private repo would depend on across the submodule boundary.
- opencode: marks desktop and core `private: true` and publishes only CLI, SDK, plugin; same option for us.

## Could not check
- Whether the Codex desktop app uses app-server (openai.com blog returned 403; docs search did not confirm).
- Exact package counts for mastra and hermes; Codex crate count (130 is entries in codex-rs, includes non-crate dirs).
- Whether Zed, Continue, Goose have CODEOWNERS, SECURITY.md, templates beyond what I listed (only root listings read).
- npm names for Goose, Zed, Continue, Cline packages (read workspace names only for Cline, not npm registry).
- Opencode, hermes, mastra local commit dates (checkouts without `git log` output for opencode; local copies may be older than remote).
- Contents of private repos or CI run times; regrets cited are inferred from file listings, not from maintainers' statements.
- The Effect v4 repo ci/release details (names only); bun, deno, uv, biome internal contents (root listings only).
