set shell := ["bash", "-uc"]

# List recipes.
default:
    @just --list

# Check out and build the pinned engine, then install the app and landing dependencies.
install:
    node tooling/install.mjs

# Choose the engine the desktop uses: `sync` (the commit in .engine-pin), `local` (your ../engine checkout), `pin [ref]` (write ../engine's HEAD or a ref to .engine-pin; the commit must be on GitHub), or `check` (fail unless the engine in use is the pinned commit).
engine mode *args:
    node tooling/engine-source.mjs {{mode}} {{args}}

# Run the desktop app: `dev` (your data), `built` (the production renderer) or `test` (an empty profile, deleted on exit). Installs first when .engine-pin or bun.lock changed. Flags go to scripts/dev.mjs: --drive, --profile=<dir>, --local-relay, --remote-debugging-port=<n>.
[positional-arguments]
app mode="dev" *flags:
    @node tooling/app.mjs "$@"

# Drive an app started with `--drive`: status, stop, go, run, click, hover, type, key, tree, text, shot, film, measure, theme, size, console, trace, eval (`just drive help`).
[positional-arguments]
drive *args:
    @node tooling/drive.mjs "$@"

# New worktree ../app-<name> on tim/<name> from origin/main, with the engine and dependencies installed.
new name:
    @node tooling/worktree.mjs new {{name}}

# Remove worktrees whose PR merged (or only app-<name>), with their local branches. Keeps any with changes, a lock, a running process or commits not in the PR. `--dry-run` only reports.
[positional-arguments]
done *args:
    @node tooling/worktree.mjs done "$@"

# Typecheck and unit-test the desktop, typecheck and unit-test the landing, run the CSS, iPhone layout and compiler checks, lint, check formatting, dead code and import rules.
check:
    node tooling/engine-source.mjs check
    node tooling/main-process-deps.mjs
    node tooling/markdown-places.mjs
    bun run check:recipes
    bun run --cwd apps/desktop typecheck
    bun run --cwd apps/desktop test
    bun run --cwd landing typecheck
    bun run --cwd landing test
    bun run css:tokens
    bun run css:rows
    bun run check:ios
    bun run css:spin
    bun run css:loops
    bun run css:overflow
    bun run css:layers
    bun run --cwd apps/desktop check:compiler
    bun run lint
    bun run format:check
    bun run knip
    bun run depcruise

# Run the CI checks before every git push from this clone: baselines may not rise, then just check.
hooks:
    git config core.hooksPath .githooks

# Lower the checked-in baselines to the current counts (never raises one).
ratchet:
    node tooling/css-tokens.mjs --update
    node tooling/contract-ratchet.mjs
    bun run depcruise --baseline --baseline-mode shrink-only
    bun run lint

# Build the Desktop app (its server bundle comes from the @arden-hq/server package).
build:
    bun run --cwd apps/desktop build

# Build a local macOS ARM64 app directory, signed ad hoc. Without a signature macOS kills it at launch ("Code Signature Invalid"): the builder edits the Electron binary after its linker signature.
package:
    bun run --cwd apps/desktop build
    cd apps/desktop && bunx electron-builder --mac dir --arm64 -c.mac.identity=null -c.mac.forceCodeSigning=false -c.mac.notarize=false
    codesign --force --deep --sign - apps/desktop/release/mac-arm64/Arden.app

# Release from main: next version from PR labels (or the one given), commit + tag it, push the tag; CI builds, smoke-tests and publishes. docs/releasing.md.
release version="":
    node apps/desktop/scripts/release/release.mjs {{version}}

# Point the live feed back at an earlier published version (pushes publish-v<version>; the Release workflow's publish job switches the feed).
release-rollback version:
    node -e 'if (require("./apps/desktop/electron/release-channel.cjs").releaseChannel(process.argv[1]) === undefined) { console.error("Usage: just release-rollback X.Y.Z | X.Y.Z-beta.N"); process.exit(1); }' "{{version}}"
    git tag -a "publish-v{{version}}" -m "Publish Arden {{version}}"
    git push origin "publish-v{{version}}"
    @echo "CI switches the live feed to {{version}} (Actions → Release, publish job)."

# Smoke-test updating from a published version to what the live feed offers now, on a clean CI Mac (the Update smoke workflow).
release-smoke from:
    node -e 'if (require("./apps/desktop/electron/release-channel.cjs").releaseChannel(process.argv[1]) === undefined) { console.error("Usage: just release-smoke X.Y.Z | X.Y.Z-beta.N"); process.exit(1); }' "{{from}}"
    git tag -a "smoke-v{{from}}" -m "Update smoke from Arden {{from}}"
    git push origin "smoke-v{{from}}"
    @echo "CI installs {{from}}, updates it to the live feed's version and reports each stage (the Update smoke workflow)."
