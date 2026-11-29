# Agent guide

Rules for contributors and coding agents across the Arden monorepo (engine libraries, server, CLI, relay, macOS desktop app, iPhone app and landing site).

## Core rules

- TypeScript: read `.claude/skills/ts-style/SKILL.md` before writing any.
- Effect: read `node_modules/effect/AGENTS.md` completely before writing Effect code; for APIs it does not cover, search `node_modules/effect/src`.
- Tools and steering: read `libs/loop/README.md` (Background tools and steering) before changing tool execution or provider capabilities.
- Database: every schema or data-shape change is a numbered migration; follow `docs/recipes/add-migration.md`. Never edit a released migration; fix forward. Heavy row rewrites are backfills (`persistence/sqlite/backfills/`), not blocking migrations.
- Tool inputs: the model names a page, task, offer, chat or mail by link or slug, never by a hash, and never passes a version code back. The server keeps "did this change since the run read it" itself, in the run's `observations`. `tool-contract.ts` refuses a hash input at start.
- Before a commit: run `just check` (or `just check-desktop` / `just check-engine` for scoped changes) and commit only when it passes.
- When a check keeps failing: after three fix attempts on the same check, stop. Tell the owner what fails, what you tried and the cause you suspect. Do not retry it, skip it or loosen it.

## Verify delivery against intent

Before implementation, derive a short acceptance checklist from the user's requests and corrections. Do not silently narrow the scope.

Before declaring completion, use an independent reviewer subagent to compare those requests against the actual code and verification evidence. The implementer's summary is not proof.

Report missing requirements, narrowed scope, and unsupported claims. Distinguish working machinery from achieving the requested outcome. Fix gaps within the authorized scope before declaring completion. Explicitly identify anything still incomplete.

## Development ledger

Every feature gets a development ledger (the `development-ledger` skill), started before the first edit. A feature is new or changed behaviour a person or the model can see; one bug fix or a docs change does not need one. The ledger holds the request in the owner's words, the acceptance checklist, decisions with their reasons, and what was checked.

Keep it in `.local/ledgers` of the main checkout, which git ignores. A worktree's own `.local` is deleted with the worktree, so from a worktree use:

```bash
ledger.py new "Title" --root "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.local/ledgers" --intent-file -
```

Resume one with `ledger.py list` from the main checkout.

## Task recipes

For a task in this table, read its file in `docs/recipes` before you start. Each one shows a real past change file by file and ends with a check to run. `just check` fails when a recipe names a file that is gone.

| Task | Recipe |
|---|---|
| Add, change or remove a table, column, index or trigger | `docs/recipes/add-migration.md` |
| Add a tool the model can call, or change one | `docs/recipes/add-tool.md` |
| Add a model provider or model server | `docs/recipes/add-provider.md` |
| Add an outside event that can start an Automation | `docs/recipes/add-outside-event.md` |
| Adopt an engine change in the desktop | `docs/recipes/follow-engine-change.md` |
| Add a UI component | `docs/recipes/add-component.md` |

## One behavior, one implementation

The minimum bar for every change (owner, 2026-10-19). One behavior has one implementation, used everywhere it applies: one shared component for a UI role (dialog, scrim, header, row, card), one owner for a rule (who sees an ask, who is told it changed), one helper or token for a format. Never a copy per page, per feature or per write site, even when the copy looks fine. A second recipe for the same thing is a bug ranked with accessibility blockers, never polish. When you find one, fix the source: make the shared path the only path and retire the others (delete, or add a lint guard so a second recipe cannot come back). Adding another per-site call to cover a missed case is the same bug.

### A reported bug is a class, not a spot

The owner rule, 2026-11-01. When the owner points at one place (a padding, a gap, a corner, a row, a wording), the fix covers every place with the same role in the app, never only the place shown. Run `/principle-foundational-thinking` first. Every fix, and every brief that asks for one, has these four parts:

1. **Find the class.** Find every site with the same role: every list row, every card, every dialog head, every gap between chat items. Count them, and report the count.
2. **One implementation.** A shared component, primitive or rule (`components/layout/`, a token, a domain function) owns the behavior. Every site uses it. Feature code never sets the values itself.
3. **Delete the rest.** Remove the per-site values, overrides, calc compensations and negative margins it replaces.
4. **Guard.** Add a lint or `css:tokens` rule, or lower a baseline, so a second copy cannot come back.

Merge gate: a fix that changes only the reported site, adds a value outside the shared owner, or leaves sites with the same role on their own recipe goes back unmerged. UI proof is measured in the real layout (Chromium or the live app, pixel numbers), for every site of the class, not judged by eye from one screenshot.

### Shared pieces work by default

The owner rule, 2026-11-01: shared components must work well by default, without per-screen padding overrides.

1. **The container places its children and sets their spacing.** A surface, card, section, menu or list wraps each child, puts the gap and separators between them, and picks the first and last child's inset.
2. **Children read the container's values.** The container publishes its inset, text line and corner as CSS variables (`--surface-inset`, the row tokens, `--r-self`), so a child has the right spacing in any container without being told.
3. **Screens pass no spacing, `className` or `style` to structural pieces.** Structural pieces (Surface, Section, Card, Stack, row lists, menu, Disclosure) have closed props. When a screen needs a size the piece lacks, add that step to the piece for every screen.
4. **A screen that needs a fix in its own CSS points at a gap in the shared piece.** Fix the piece, measure every consumer, then delete the screen's fix.

### Blast radius before every change

Before building, and again before reporting, list every surface and behavior the change touches: every consumer of the component, token, rule or function you edit, plus the owner decisions for that area (this file, `docs/`). Show each listed surface after the change: a screenshot, or a measured rect table, for each.

## Desktop components

Before any UI work in the desktop app, read the component catalog, `apps/desktop/src/components/README.md`: one shared component per role, plus the styles and tokens. Feature code (`src/features`, `src/app`) composes from it only. If a role is missing, add the shared component and its catalog line first, never a local one. Lint (`contracts/feature-primitives.mjs`) and `css:tokens` hold raw controls, widget roles, portals and feature stylesheets to shrink-only baselines (`tooling/baselines/contracts.json`, `feature-css.json`).

## Copy

Words shown or sent to the owner, and prompts that teach the model to write them, follow `docs/copy.md`: show the question or the action itself.

## Temporary demos

Temporary demos and their captures live under the ignored `.local/demos/<name>/`. Reuse the real renderer and styles; do not copy UI. Delete finished demo output after seven days without changes; never delete source, user data or unfinished work.

## Desktop scrolling

Every box in the desktop app that scrolls wears the house scroll edge, never a bare `overflow: auto`. One fade: the `.scroll-fade` mask on the scroller itself (`design/scroll.css`), its ramps written by the scroller's own scroll event (`components/ui/scrollFade.ts`). `EdgeScroll` is the scroller; `useScrollFade` / `fadeEdges` serve a box that must be another element (a `ul`, a library viewport). Nothing else writes the class. A header never floats over its list: it sits above the scroller in normal flow. No blur at list edges. Never on a box that paints (fill, border, shadow): that box is a frame (`.scroll-frame`) and its body scrolls and wears the fade. Reach per box: `--scroll-edge-start` / `--scroll-edge-end` (28px / 48px defaults, 0 = off). No CSS scroll-driven animation (it crashed Electron 43; `tooling/css-tokens.mjs` holds it).

## Running and driving the app

Start a worktree with `just new <name>` (`../arden-<name>`) and run the app with `just app`. To check a change in the real app, start `just app test --drive` (an empty profile, hidden window, never your data) and act on it with `just drive` (`apps/desktop/README.md`, "Driving the app"). Quit it with `just drive stop`. After a merge, `just done`.

## Desktop performance diagnostics

For UI delays, record a trace with the running desktop's recorder before proposing an optimization ([`apps/desktop/README.md`](apps/desktop/README.md#agent-recording)). Do not interrupt a recording the user started. Say which build and which action you measured; a fixture capture does not prove the installed build has the change. Traces can contain URLs; do not upload them without asking.

## Pull request descriptions

A full agent-written PR description is accurate but too long to read. Write every PR description in this shape ([Simon Willison, 2026-11-09](https://simonwillison.net/2026/Nov/9/details-summary/)):

1. One or two sentences first: what the change does and whether it needs a close look. Check each claim against the diff; this is the part a person vouches for.
2. A screenshot when the change is visible.
3. The full description in a collapsed block, labeled with the model and effort. Keep the blank lines, or GitHub does not render the Markdown inside:

```html
<details>
<summary>Claude Opus 5.5, medium effort (the model and effort used)</summary>

…the full description…

</details>
```

A PR that changes `apps/` needs exactly one release label, or the Release label check fails. Add it when you open the PR, for example `gh pr create --label "release: patch"`: `major`, `minor` or `patch` for a change people see in the app, `none` for one they do not. `just release` reads these labels to pick the next version (`docs/releasing.md`).

## Workspace and releases

Engine libraries (`libs/*`), server (`apps/server-ts`), CLI (`apps/cli`), relay (`apps/relay`) and desktop (`apps/desktop`) share one Bun workspace. `apps/desktop` imports `@arden-hq/*` via `"workspace:*"`.

- Desktop releases use `vX.Y.Z` tags (`just release`, `.github/workflows/release-desktop.yml`).
- Engine npm releases use `engine-vX.Y.Z` tags (`just release-npm X.Y.Z`, `.github/workflows/release-npm.yml`).
- PR CI (`.github/workflows/ci.yml`) runs `engine`, `desktop-checks`, `desktop-build` and `secrets` in parallel without secrets.
- `.github/workflows/packaged-launch.yml` packages the macOS app from `main` each night that has a new commit, installs it on a clean Mac and waits for its server to report ready (`apps/desktop/scripts/release/launch-smoke.mjs`); never run that script on your own Mac.
