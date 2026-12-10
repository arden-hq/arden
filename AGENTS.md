# Agent guide

Rules for contributors and coding agents across the Arden monorepo (`apps/desktop`, `apps/ios`, `apps/server`, `apps/cli`, `apps/relay`, `libs/*`).

## Core rules

- **TypeScript:** read `.agents/skills/ts-style/SKILL.md` before writing or refactoring TS.
- **Effect:** read `node_modules/effect/AGENTS.md` before writing Effect code; check `node_modules/effect/src` for uncovered APIs.
- **Tools and steering:** read `libs/loop/README.md` before changing tool execution or provider capabilities.
- **Database:** every schema or data-shape change is a new numbered migration (`.agents/skills/add-migration/SKILL.md`). Never edit a released migration; heavy row rewrites go in `apps/server/src/persistence/sqlite/backfills/`.
- **Tool inputs:** models reference pages, tasks, offers, chats and mail by link or slug, never by hash or version code (`tool-contract.ts` rejects hashes at start).
- **Copy:** user-facing words and model prompts follow `docs/copy.md`.
- **Checks:** run `just check` (or `just check-desktop` / `just check-engine`) before committing, and `just push` (runs `just check-shared` + checks for untracked files) to push. Stop after 3 failed attempts on the same check instead of skipping or loosening it.

## Skills

Task-specific guides live in `.agents/skills/` (`ts-style`, `verify`, `add-migration`, `add-tool`, `add-provider`, `add-outside-event`, `follow-engine-change`, `add-component`). `just check` fails if any skill cites a missing repo file.

## Desktop UI rules

- **Component catalog:** read `apps/desktop/src/components/README.md` first. Feature code (`src/features`, `src/app`) composes shared primitives only; add missing roles to `src/components/` rather than creating per-screen copies.
- **One owner per behavior:** fix bugs across the whole class of sites, not just the reported spot. Containers own child spacing and tokens (`--surface-inset`, `--r-self`); screens do not pass spacing overrides to structural primitives.
- **Scrolling:** use `EdgeScroll` or `useScrollFade` / `fadeEdges` (`.scroll-fade` in `design/scroll.css`) instead of bare `overflow: auto`. Never use CSS scroll-driven animations (crashes Electron 43; guarded by `css:tokens`).
- **Driving the app:** use `just app test --drive` (ephemeral profile, hidden window, never `~/.arden`) + `just drive <cmd>` (`apps/desktop/README.md`). Quit with `just drive stop`. Temporary demos go in gitignored `.local/demos/`. Worktrees live in `../worktrees/<name>` (`just new <name>`, `just done`).

## Workspace and releases

- One Bun workspace (`libs/*`, `apps/{server,cli,relay,desktop}`). All packages are private; `apps/desktop` imports `@arden-hq/*` via `"workspace:*"`.
- PRs touching `apps/` or `libs/` carry one `release: major|minor|patch|none` label (`.github/workflows/release-label.yml` defaults unlabeled PRs to `release: none` and fails if more than one is attached).
- Desktop releases tag `vX.Y.Z` via `just release` (`.github/workflows/release-desktop.yml`, `docs/releasing.md`).
- PR CI (`.github/workflows/ci.yml`) runs `shared` (format, knip, skills, markdown), `engine` (Node 24.22.3), `desktop-checks` (Node 26), `desktop-build` and `secrets` without secrets.
- Never run `apps/desktop/scripts/release/launch-smoke.mjs` locally (CI-only nightly macOS check).
