# How many npm packages should the engine publish?

Date: 2026-11-09. Tags: [code] seen in a repo or on the npm registry; [inferred] my reading.
Question from the owner: merge the libs into the project instead of publishing each lib?

## What the app actually uses

The desktop imports 4 of the 12 published packages [code, `git grep` in arden-app]:

| Package | Import sites | Kind |
|---|---|---|
| `@arden-hq/protocol` (many subpaths) | ~500 | API contracts |
| `@arden-hq/std` | ~170 | small helpers |
| `@arden-hq/answer-ui` | 9 | answer block definition |
| `@arden-hq/server` | 1 (`build-server.mjs` bundles it) | the server |

`sqlite-thread` is named only by the server build. jobs, journal, loop, revisions, prompt-template, relay-protocol and headless are never imported by the app.

## What others publish

| Project | Kind | Internal packages | Published | Evidence |
|---|---|---|---|---|
| opencode (Bun + Effect, closest to us) | product | ~20 workspace packages marked `private` (`core`, `server`, `protocol`, `llm`, `schema`, `effect-sqlite-node`); `core` and `server` names reserved on npm at `0.0.0-reserved.0`, never published | `opencode-ai` (compiled binary per platform), `@opencode-ai/sdk` (no internal deps), `@opencode-ai/plugin` | [code] `~/src/refs/opencode` package.json files; npm registry |
| Codex (Rust) | product | crates, not on npm | `@openai/codex` (binary per platform), `@openai/codex-sdk` | [code] npm registry |
| Gemini CLI | product | none published separately | `@google/gemini-cli-core` (46 MB, everything inside), `@google/gemini-cli`, a2a server, sdk | [code] npm registry |
| pi | toolkit for others to build on | none | 10 fine-grained packages (`pi-ai`, `pi-agent-core`, `pi-tui`, ...) | [code] `~/src/refs/pi` |
| Mastra | framework | none | 100+ packages | [code] `~/src/refs/mastra` |

Pattern: **products keep their internal libraries as private workspace folders and publish a few bundles: the runnable thing plus a client/SDK.** Frameworks meant to be assembled by outsiders publish every lib. [inferred from the table]

Arden is a product. Its libs (journal, jobs, sqlite-thread, revisions, ...) are internal pieces of the server, not things outsiders assemble. [inferred]

## Recommendation

Keep the libs as folders in the engine repo (they keep their boundaries, tests and import rules; opencode does the same). Change what is published:

- **Publish 4:** `@arden-hq/server` (with the internal libs bundled inside it), `@arden-hq/protocol`, `@arden-hq/std`, `@arden-hq/answer-ui`. These are exactly what the app imports.
- **Make the other 8 private** (never published again). Deprecate their 0.1.0 on npm.

Why not merge the folders into the server: it changes nothing the app sees, loses the import boundaries depcruise enforces, and opencode, the closest project, keeps ~20 internal packages. [inferred]

Why not one single package: the app uses protocol from the browser renderer and the server in Node. One package would make the renderer install the server's native dependencies (node-pty, ripgrep, sqlite). Codex and opencode both keep the SDK separate from the runnable for this reason. [inferred]

Cost: the server build must bundle the internal libs (`bun build` with every third-party dependency left external). About half a day. Renovate and the release flow stay as built.

## Not checked

The private side of any project (how Codex desktop pins the CLI). Whether opencode's desktop consumes its own packages through npm (it lives in the same repo, so it uses the workspace).
