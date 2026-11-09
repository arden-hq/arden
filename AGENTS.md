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

Grok and Muse show what holds this. Their pieces with almost no per-screen
padding fixes are the ones where the container owns its children's layout:
- Grok menus: 1 fix in 63 items. Grok settings sections: 0 in 34.
- Muse settings cards: 1 in 196. Muse settings pages: 0 in 50.

Their bare boxes, which screens fill freely, get padded at nearly every site:
- Grok dialog bodies: about 14 in 40. Grok list items: 5 in 5.
- Muse popovers: 9 in 9. Muse list cells: 16 in 123.

Evidence: `exploration/references/grok-muse-components.md` in the old `ntrp` repo.

So, in Arden:

1. **The container places its children and sets their spacing.**
   - A surface, card, section, menu or list wraps each child.
   - It puts the gap and the separators between them, and picks the first and last child's inset.
   - A screen never places a separator or a gap by hand.
2. **Children read the container's values.**
   - The container publishes its inset, text line and corner as CSS variables.
   - Children read those variables (`--surface-inset`, the row tokens, `--r-self`), so a child has the right spacing in any container without being told.
   - Grok does this with `--ui-menu-row-padding-inline` and its siblings.
3. **Screens pass no spacing, `className` or `style` to structural pieces.**
   - Structural pieces are Surface, its head and body, Section, Card, Stack, the row lists, the menu, and Disclosure.
   - They have closed props: a fixed size or density table, with no open style door.
   - When a screen needs a size the piece lacks, add that step to the piece for every screen. Never patch it at the site.
   - Grok and Muse both patch missing size steps per site (a 46px list item at 5 of 5 sites); Arden adds the step instead.
4. **A screen that needs a fix in its own CSS points at a gap in the shared piece.**
   - Fix the piece, measure every consumer (see "Blast radius"), then delete the screen's fix.
   - The layout and css:tokens guards hold the count down.

## Blast radius before every change

The owner rule, 2026-11-01: a fix that breaks something else is not a fix.
Before building, and again before reporting, list every surface and behavior
the change touches: every consumer of the component, token, rule or function
you edit, plus the owner decisions and research notes for that area (AGENTS.md; older
notes: ISSUES.md and `exploration/references/` in the old `ntrp` repo). Read those decisions and follow them.
Never contradict a researched or decided behavior. For example, live status
follows the Grok model in `agent-progress.md`.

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

Temporary demos and their captures or traces live under the ignored
`.local/demos/<name>/` root. Reuse the real renderer and styles; do not copy UI.
Track decision summaries in their appropriate project directories. Purge
only completed or inactive disposable output after seven days without changes.
Never purge product source, reusable harnesses, user data, databases, worktrees,
datasets, or unfinished artifacts. A Desktop rescue ZIP the owner explicitly keeps is exempt.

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

# Desktop performance diagnostics

For UI delays, use the running desktop's bounded recorder before proposing an
optimization. There is no recording script: the running app serves a local
HTTP recorder (`/status`, `/start`, `/stop`, `/export`), documented in
[`apps/desktop/README.md`](apps/desktop/README.md#agent-recording). Export
saves the trace locally without a file dialog. Use explicit start/stop
requests; do not toggle recording through renderer JavaScript. Do not
interrupt a recording the user started.

Reproduce the reported action during capture, export the JSON, and inspect its
`arden:` timing entries alongside Chromium work. Recording ends after 60 seconds
and retains a 64 MB rolling buffer. The trace measures desktop processes;
server/model waits need the existing model-request diagnostics. A successful
fixture capture does not prove an installed build contains the change. State
which build and interaction were measured. Traces can contain URLs and execution
details; do not upload them without authorization.

# Engine

The engine (server, protocol, libraries) is the public repo `arden-engine`.
For work on both, check it out beside this one as `../engine`. The desktop takes its packages
(`@arden-hq/protocol`, `@arden-hq/server`, …) as npm dependencies, and Renovate
opens one pull request after each engine release. To change both repos together,
run `just link` in `../engine`, then `just engine local` here; run `just engine npm`
before you commit (`just check` fails on a committed local link). A change to the
engine goes to the engine repo first.

# Before every commit

Run `just check` and commit only when it passes: the desktop and landing
typechecks, the CSS and compiler checks, lint (oxlint, `oxlint.config.ts`) and
format (oxfmt). A site that keeps a lint violation on purpose carries an inline
`// oxlint-disable-next-line <rule> -- <reason>`. The baselines in
`tooling/baselines/` only go down (`just ratchet`).

# CI

`.github/workflows/ci.yml` runs `just check` and the desktop build on pushes to
`main` and pull requests into it. Release workflows build, sign and publish the
desktop from a `v*` tag (`just release`, `docs/releasing.md`).
