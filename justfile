set shell := ["bash", "-uc"]

# List recipes.
default:
    @just --list

# Install workspace and landing dependencies.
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
    bun run --cwd apps/server-ts start

# Run the self-hosted relay (Bun + SQLite). APNs push needs ARDEN_APNS_KEY_PATH, ARDEN_APNS_KEY_ID and ARDEN_APNS_TEAM_ID.
relay port="8787" db="relay.db":
    bun --conditions=arden-source apps/relay/src/bun/main.ts --port {{port}} --db {{db}}

# New worktree ../arden-<name> on tim/<name> from origin/main, with dependencies installed.
new name:
    @node tooling/worktree.mjs new {{name}}

# Remove worktrees whose PR merged (or only arden-<name>), with their local branches. Keeps any with changes, a lock, a running process or commits not in the PR. `--dry-run` only reports.
[positional-arguments]
done *args:
    @node tooling/worktree.mjs done "$@"

# Run engine typechecks, lint, dead code, import rules, tests and SQL speed checks.
check-engine:
    bun run typecheck:libs
    bun run typecheck:server
    bun run typecheck:cli
    bun run --cwd apps/relay typecheck
    bun run check:tells
    bun run check:decision-words
    bun run check:recipes
    node tooling/markdown-places.mjs
    bun run lint:engine
    bun run format:check
    bun run knip:engine
    bun run depcruise:engine
    just test-engine
    just speed

# Run desktop and landing typechecks, unit tests, CSS/iPhone/compiler checks, lint, dead code and import rules.
check-desktop:
    node tooling/main-process-deps.mjs
    node tooling/markdown-places.mjs
    bun run check:recipes
    bun run --cwd apps/desktop typecheck
    bun run --cwd apps/desktop test
    bun run --cwd landing typecheck
    bun run --cwd landing test
    bun run css:tokens
    bun run check:ios
    bun run css:spin
    bun run css:loops
    bun run css:overflow
    bun run css:layers
    bun run --cwd apps/desktop check:compiler
    bun run lint:desktop
    bun run format:check
    bun run knip:desktop
    bun run depcruise:desktop

# Run every check across the monorepo (engine + desktop + landing).
check:
    just check-desktop
    just check-engine

# Run the CI checks before every git push from this clone.
hooks:
    git config core.hooksPath .githooks

# Run engine test suites.
test-engine:
    bun run test:libs
    bun run test:server
    bun run test:cli
    bun run test:dist
    bun run --cwd apps/relay test

# Run desktop and landing unit tests.
test-desktop:
    bun run --cwd apps/desktop test
    bun run --cwd landing test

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

# Set every engine npm package to a new version, commit and tag engine-vX.Y.Z; pushing the tag publishes to npm (.github/workflows/release-npm.yml).
release-npm version:
    node tooling/release-npm.mjs version {{version}}
    bun install
    git commit -am "Release engine {{version}}"
    git tag -a "engine-v{{version}}" -m "Arden engine {{version}}"
    @echo "Push main and engine-v{{version}} to publish."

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

# Seed a database at the owner's size and at four times the history, open every screen and run every timer job on both, and fail on a statement that gets slower as the history grows. Takes minutes.
speed:
    cd apps/server-ts && ARDEN_SQL_SPEED=1 bunx vitest run --project speed

# Copy the owner's database and Memory folder into <into> for replays, reading the source only. Refuses under 10 GB free. Tests find the copy through ARDEN_REPLAY_COPY=<into>.
replay-copy into *flags:
    node --conditions=arden-source apps/server-ts/scripts/replay-copy.ts --into {{into}} {{flags}}

# Score, on the replay copy in <copy> and with no model, whether a new chat is sent the Memory pages that answer each question in the private <questions> file. Results go beside <questions>. `--baseline <results file>` fails when an expected page is sent less fully than there.
memory-test-sent questions copy *flags:
    cd apps/server-ts && ARDEN_MEMORY_TEST=sent ARDEN_MEMORY_TEST_FLAGS="{{flags}}" ARDEN_MEMORY_TEST_QUESTIONS={{questions}} ARDEN_REPLAY_COPY={{copy}} bunx vitest run --project memory-test

# Print the plan and cost of the paid "answered" memory test for <questions> on the replay copy in <copy>, from first turns measured there. Sends nothing to a model; the paid run is not built.
memory-test-answered questions copy *flags:
    cd apps/server-ts && ARDEN_MEMORY_TEST=answered ARDEN_MEMORY_TEST_FLAGS="{{flags}}" ARDEN_MEMORY_TEST_QUESTIONS={{questions}} ARDEN_REPLAY_COPY={{copy}} bunx vitest run --project memory-test

# Run, on the replay copy in <copy>, the check the server runs each minute for Memory files changed outside Arden, and print by page path what it took in, what it set aside and why, the files not in Memory, and each page's last outside change. Prints no page text.
memory-outside-edits copy:
    cd apps/server-ts && ARDEN_OUTSIDE_EDITS=1 ARDEN_REPLAY_COPY={{copy}} bunx vitest run --project outside-edits

# Print, on the replay copy in <copy> and with no model, each kind of Memory finding (shared long sentences, pages nothing links to, two dated status lines, log sections, pages over their limit, broken redirects and links, folders without a README, empty pages, shared titles, stray files) with its count and page paths. Prints no page text.
memory-shape copy:
    cd apps/server-ts && ARDEN_MEMORY_SHAPE=1 ARDEN_REPLAY_COPY={{copy}} bunx vitest run --project memory-shape
