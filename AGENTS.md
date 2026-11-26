# Verify delivery against intent

Before implementation, derive a short acceptance checklist from the
user's requests and corrections. Do not silently narrow the scope.

Before declaring completion, use an independent reviewer subagent to
compare those requests against the actual code and verification evidence.
The implementer's summary is not proof.

Report missing requirements, narrowed scope, and unsupported claims.
Distinguish working machinery from achieving the requested outcome.
Fix gaps within the authorized scope before declaring completion.
Explicitly identify anything still incomplete.

# Development ledger

Every feature gets a development ledger (the `development-ledger` skill), started
before the first edit. A feature is new or changed behaviour a person or the model
can see; one bug fix or a docs change does not need one. The ledger holds the
request in the owner's words, the acceptance checklist from the section above,
decisions with their reasons, and what was checked.

Keep it in `.local/ledgers` of the main checkout, which git ignores. A worktree's
own `.local` is deleted with the worktree, so from a worktree use:

```bash
ledger.py new "Title" --root "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.local/ledgers" --intent-file -
```

Resume one with `ledger.py list` from the main checkout.

# Task recipes

For a task in this table, read its file in `docs/recipes` before you start. Each
one shows a real past change file by file and ends with a check to run. (Here
"recipe" means a how-to file. In the next section it means a second copy of an
implementation.) `just check` fails when a recipe names a file that is gone.

| Task | Recipe |
|---|---|
| Adopt an engine change in the desktop, or change both repos together | `docs/recipes/follow-engine-change.md` |
| Add a UI component | `docs/recipes/add-component.md` |

# One behavior, one implementation

The minimum bar for every change (owner, 2026-10-19). One behavior has one
implementation, used everywhere it applies: one shared component for a UI role
(dialog, scrim, header, row, card), one owner for a rule (who sees an ask, who
is told it changed), one helper or token for a format. Never a copy per page,
per feature or per write site, even when the copy looks fine. A second recipe
for the same thing is a bug ranked with accessibility blockers, never polish.
When you find one, fix the source: make the shared path the only path and
retire the others (delete, or add a lint guard so a second recipe cannot come
back). Adding another per-site call to cover a missed case is the same bug.

## A reported bug is a class, not a spot

The owner rule, 2026-11-01. When the owner points at one place (a padding, a gap,
a corner, a row, a wording), the fix covers every place with the same role in the
app, never only the place shown. Run /principle-foundational-thinking first.
Every fix, and every brief that asks for one, has these four parts:

1. **Find the class.** Find every site with the same role: every list row, every
   card, every dialog head, every gap between chat items. Count them, and
   report the count.
2. **One implementation.** A shared component, primitive or rule
   (`components/layout/`, a token, a domain function) owns the behavior. Every
   site uses it. Feature code never sets the values itself.
3. **Delete the rest.** Remove the per-site values, overrides, calc
   compensations and negative margins it replaces.
4. **Guard.** Add a lint or `css:tokens` rule, or lower a baseline, so a second
   copy cannot come back.

Merge gate: a fix that changes only the reported site, adds a value outside the
shared owner, or leaves sites with the same role on their own recipe goes back
unmerged. UI proof is measured in the real layout (Chromium or the live app,
pixel numbers), for every site of the class, not judged by eye from one
screenshot.

### Shared pieces work by default

The owner rule, 2026-11-01: "the shared components must work good by default,
without any 'i checked and fixed padding by 20px in this screen', otherwise we
would get the same code as before".

1. **The container places its children and sets their spacing.**
   - A surface, card, section, menu or list wraps each child.
   - It puts the gap and the separators between them, and picks the first and last child's inset.
   - A screen never places a separator or a gap by hand.
2. **Children read the container's values.**
   - The container publishes its inset, text line and corner as CSS variables.
   - Children read those variables (`--surface-inset`, the row tokens, `--r-self`), so a child has the right spacing in any container without being told.
3. **Screens pass no spacing, `className` or `style` to structural pieces.**
   - Structural pieces are Surface, its head and body, Section, Card, Stack, the row lists, the menu, and Disclosure.
   - They have closed props: a fixed size or density table, with no open style door.
   - When a screen needs a size the piece lacks, add that step to the piece for every screen. Never patch it at the site.
4. **A screen that needs a fix in its own CSS points at a gap in the shared piece.**
   - Fix the piece, measure every consumer (see "Blast radius"), then delete the screen's fix.
   - The layout and css:tokens guards hold the count down.

## Blast radius before every change

The owner rule, 2026-11-01: a fix that breaks something else is not a fix.
Before building, and again before reporting, list every surface and behavior
the change touches: every consumer of the component, token, rule or function
you edit, plus the owner decisions for that area (this file, `docs/`). Follow
them; never contradict a decided behavior.

Show each listed surface after the change: a screenshot, or a measured rect
table, for each. A change goes back unmerged when:

- its blast-radius list is missing;
- a listed surface isn't shown after the change;
- it contradicts a recorded decision.

# Desktop components

Before any UI work in the desktop app, read the component catalog,
`apps/desktop/src/components/README.md`: one shared component per role, plus the
styles and tokens. Feature code (`src/features`, `src/app`) composes from it
only. If a role is missing, add the shared component and its catalog line
first, never a local one. Lint (`contracts/feature-primitives.mjs`) and
`css:tokens` hold raw controls, widget roles, portals and feature stylesheets to
shrink-only baselines (`tooling/baselines/contracts.json`, `feature-css.json`).

# TypeScript style

Before writing or refactoring any TypeScript, read the engine's
`.claude/skills/ts-style/SKILL.md` (`../engine` beside this repo) and follow it.

# Copy

Words shown or sent to the owner, and prompts that teach the model to write
them, follow `docs/copy.md`: show the question or the action itself.

# Temporary demos

Temporary demos and their captures live under the ignored `.local/demos/<name>/`.
Reuse the real renderer and styles; do not copy UI. Delete finished demo output
after seven days without changes; never delete source, user data or unfinished
work.

# Desktop scrolling

Every box in the desktop app that scrolls wears the house scroll edge, never a
bare `overflow: auto`. One fade: the `.scroll-fade` mask on the scroller
itself (`design/scroll.css`), its ramps written by the scroller's own scroll
event (`components/ui/scrollFade.ts`). `EdgeScroll` is the scroller;
`useScrollFade` / `fadeEdges` serve a box that must be another element (a
`ul`, a library viewport). Nothing else writes the class. A header never floats
over its list: it sits above the scroller in normal flow. No blur at list
edges. Never on a box that paints (fill, border, shadow): that box is a frame
(`.scroll-frame`) and its body scrolls and wears the fade. Reach per box:
`--scroll-edge-start` / `--scroll-edge-end` (28px / 48px defaults, 0 = off).
No CSS scroll-driven animation (it crashed Electron 43; `tooling/css-tokens.mjs`
holds it). Demos in `.local/demos` use the same class, so the demo shows the
fade the app will. A long payload in a card (a command, a body) scrolls inside
its own capped box; the card's title and buttons do not scroll away.

# Running and driving the app

Start a worktree with `just new <name>` and run the app with `just app`. To check a
change in the real app, start `just app test --drive` (an empty profile, hidden
window, never your data) and act on it with `just drive` (`apps/desktop/README.md`,
"Driving the app"). Quit it with `just drive stop`. After a merge, `just done`.

# Desktop performance diagnostics

For UI delays, record a trace with the running desktop's recorder before
proposing an optimization ([`apps/desktop/README.md`](apps/desktop/README.md#agent-recording)).
Do not interrupt a recording the user started. Say which build and which action
you measured; a fixture capture does not prove the installed build has the change.
Traces can contain URLs; do not upload them without asking.

# Pull request descriptions

A full agent-written PR description is accurate but too long to read. Write
every PR description in this shape
([Simon Willison, 2026-11-09](https://simonwillison.net/2026/Nov/9/details-summary/)):

1. One or two sentences first: what the change does and whether it needs a
   close look. Check each claim against the diff; this is the part a person
   vouches for.
2. A screenshot when the change is visible.
3. The full description in a collapsed block, labeled with the model and effort.
   Keep the blank lines, or GitHub does not render the Markdown inside:

```html
<details>
<summary>Claude Opus 5.5, medium effort (the model and effort used)</summary>

…the full description…

</details>
```

A PR that changes `apps/` needs exactly one release label, or the Release label
check fails. Add it when you open the PR, for example
`gh pr create --label "release: patch"`: `major`, `minor` or `patch` for a
change people see in the app, `none` for one they do not. `just release` reads
these labels to pick the next version (`docs/releasing.md`).

# Engine

The engine (server, protocol, libraries) is the public repo `arden-engine`. It is a
standalone service with its own releases; this repo never waits for one. The desktop
uses the engine at one commit, named in `.engine-pin`. `just install` checks that
commit out and builds it once per machine (`~/.cache/arden-engine/<commit>`), and
`.engine` is a symlink to it. `apps/desktop/package.json` names the packages by path
(`link:../../.engine/…`), so it does not change when the engine does.

To change both repos together, check the engine out beside this one as `../engine`:

1. `just engine local` here. `.engine` now points at `../engine`, uncommitted changes
   included. Run `just build` there after you change it.
2. Commit in the engine and land the commit on the engine's `main` on GitHub. A
   commit that is only on a branch can vanish, and the app commit that pinned it
   could then never be built.
3. `just engine pin` here. It writes that commit to `.engine-pin`; commit the file
   with the app change.

`just check` fails while the engine in use is not exactly the pinned commit, so what
you tested is what you commit. `just engine sync` goes back to the pin. A change to
the engine goes to the engine repo first.

# When a check keeps failing

If the same check still fails after three fix attempts, stop. Tell the owner what
fails, what you tried and the cause you suspect. Do not retry it, skip it or
loosen it.

# Before every commit

Run `just check` and commit only when it passes: the desktop and landing
typechecks, the CSS and compiler checks, lint (oxlint, `oxlint.config.ts`) and
format (oxfmt). A site that keeps a lint violation on purpose carries an inline
`// oxlint-disable-next-line <rule> -- <reason>`. The baselines in
`tooling/baselines/` only go down (`just ratchet`).

# CI

`.github/workflows/ci.yml` runs `just check` and the desktop build, as two jobs
side by side, on pushes to `main` and pull requests into it. A run with unchanged
lockfiles installs nothing: the setup action restores every `node_modules` and the
built engine. `.github/workflows/packaged-launch.yml` packages the macOS app from
`main` each night that has a new commit, installs it on a clean Mac and waits for
its server to report ready (`apps/desktop/scripts/release/launch-smoke.mjs`); never
run that script on your own Mac. Release workflows build, sign and publish the
desktop from a `v*` tag (`just release`, `docs/releasing.md`).
