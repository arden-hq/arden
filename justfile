set shell := ["bash", "-uc"]

# List recipes.
default:
    @just --list

# Install workspace dependencies.
install:
    node tooling/install.mjs

# Build the libraries, server and CLI.
build:
    bun run build:libs
    bun run build:server
    bun run build:cli

# Build the desktop app (also builds workspace libraries and server bundle).
build-desktop:
    bun run --cwd apps/desktop build

# Run the desktop app: `dev` (your data), `built` (the production renderer) or `test` (an empty profile, deleted on exit). Installs first when bun.lock changed. Flags go to scripts/dev.mjs: --drive, --profile=<dir>, --local-relay, --remote-debugging-port=<n>.
[positional-arguments]
app mode="dev" *flags:
    @node tooling/app.mjs "$@"

# Open the lightweight UI playground in a browser (Vite only, no Electron or daemon).
playground:
    bun run --cwd apps/desktop playground

# Drive an app started with `--drive`: status, stop, go, run, click, hover, type, key, tree, text, shot, film, measure, theme, size, console, trace, eval (`just drive help`).
[positional-arguments]
drive *args:
    @node tooling/drive.mjs "$@"

# Run the arden CLI, for example `just arden exec "Say hello"`.
[no-cd]
[no-exit-message]
[positional-arguments]
arden *args:
    @node "{{justfile_directory()}}/apps/cli/dist/main.js" "$@"

# Build and run the standalone server.
server:
    bun run build:libs
    bun run build:server
    bun run --cwd apps/server start

# Run the self-hosted relay (Bun + SQLite). APNs push needs ARDEN_APNS_KEY_PATH, ARDEN_APNS_KEY_ID and ARDEN_APNS_TEAM_ID.
relay port="8787" db="relay.db":
    bun --conditions=arden-source apps/relay/src/bun/main.ts --port {{port}} --db {{db}}

# New worktree ../worktrees/<name> on a branch from origin/main (or local main), with APFS-cloned Electron and compiler cache.
[positional-arguments]
new name:
    @node tooling/worktree.mjs new "$1"

# Remove managed worktrees whose PR merged (or only <name>), with their local branches. Keeps any with changes, a lock, a running process or unmerged commits. `--dry-run` only reports.
[positional-arguments]
done *args:
    @node tooling/worktree.mjs done "$@"

# Run fast monorepo-wide checks (markdown places, skills, format, knip).
check-shared:
    node tooling/markdown-places.mjs
    bun run check:skills
    bun run format:check
    bun run knip

[private]
_check-engine-only:
    bun run typecheck:libs
    bun run typecheck:server
    bun run typecheck:cli
    bun run --cwd apps/relay typecheck
    bun run check:tells
    bun run check:decision-words
    bun run lint:engine
    bun run depcruise:engine
    just test-engine
    just speed

[private]
_check-desktop-only:
    node tooling/main-process-deps.mjs
    bun run --cwd apps/desktop typecheck
    bun run --cwd apps/desktop test
    bun run css:tokens
    bun run check:ios
    bun run css:spin
    bun run css:loops
    bun run css:overflow
    bun run css:layers
    bun run --cwd apps/desktop check:compiler
    bun run lint:desktop
    bun run depcruise:desktop

# Run engine typechecks, lint, dead code, import rules, tests and SQL speed checks.
check-engine:
    just check-shared
    just _check-engine-only

# Run desktop typechecks, unit tests, CSS/iPhone/compiler checks, lint, dead code and import rules.
check-desktop:
    just check-shared
    just _check-desktop-only

# Run every check across the monorepo (engine + desktop).
check:
    just check-shared
    just _check-desktop-only
    just _check-engine-only

# Verify clean tree + fast shared checks (format, knip, skills, markdown), then git push.
[positional-arguments]
push *args:
    @if [ -n "$(git status --porcelain)" ]; then echo "Uncommitted or untracked files — commit, stash, or remove them before pushing:" >&2; git status --short >&2; exit 1; fi
    just check-shared
    git push "$@"

# Run engine test suites.
test-engine:
    bun run test:libs
    bun run test:server
    bun run test:cli
    bun run --cwd apps/relay test

# Run desktop unit tests.
test-desktop:
    bun run --cwd apps/desktop test

# Run every test suite across the monorepo.
test:
    just test-desktop
    just test-engine

# Build a local macOS ARM64 app directory, signed ad hoc. Without a signature macOS kills it at launch ("Code Signature Invalid"): the builder edits the Electron binary after its linker signature.
package:
    bun run --cwd apps/desktop build
    cd apps/desktop && bunx electron-builder --mac dir --arm64 -c.mac.identity=null -c.mac.forceCodeSigning=false -c.mac.notarize=false
    codesign --force --deep --sign - apps/desktop/release/mac-arm64/Arden.app

# Release desktop from main: next version from PR labels (or the one given), commit + tag vX.Y.Z, push; CI builds, smoke-tests and publishes. docs/releasing.md.
release version="":
    node apps/desktop/scripts/release/release.mjs {{version}}

# Point the live desktop feed back at an earlier published version (pushes publish-v<version>; the Release Desktop workflow's publish job switches the feed).
release-rollback version:
    node -e 'if (require("./apps/desktop/electron/release-channel.cjs").releaseChannel(process.argv[1]) === undefined) { console.error("Usage: just release-rollback X.Y.Z | X.Y.Z-beta.N"); process.exit(1); }' "{{version}}"
    git tag -a "publish-v{{version}}" -m "Publish Arden {{version}}"
    git push origin "publish-v{{version}}"
    @echo "CI switches the live feed to {{version}} (Actions → Release Desktop, publish job)."

# Smoke-test updating from a published version to what the live feed offers now, on a clean CI Mac (the Update smoke workflow).
release-smoke from:
    node -e 'if (require("./apps/desktop/electron/release-channel.cjs").releaseChannel(process.argv[1]) === undefined) { console.error("Usage: just release-smoke X.Y.Z | X.Y.Z-beta.N"); process.exit(1); }' "{{from}}"
    git tag -a "smoke-v{{from}}" -m "Update smoke from Arden {{from}}"
    git push origin "smoke-v{{from}}"
    @echo "CI installs {{from}}, updates it to the live feed's version and reports each stage (the Update smoke workflow)."

# Seed a database at production size and at four times the history, open every screen and run every timer job on both, and fail on a statement that gets slower as the history grows. Takes minutes.
speed:
    cd apps/server && ARDEN_SQL_SPEED=1 bunx vitest run --project speed
