# Arden desktop

The Arden app for macOS. It is an Electron client. It starts the Arden server (`@arden-hq/server`, from the engine repository) as a child process and talks to it.

## Run

You need Node.js 26 or later and Bun 1.4.4 or later. `just install` builds the engine at the commit in `.engine-pin`. To run against your own engine checkout, see `just engine local` in the root `AGENTS.md`.

```bash
just install                                                # from the app root
just desktop                                                # same as: bun run --cwd apps/desktop dev
```

`dev` builds the server bundle from the engine package, then starts Electron and Vite. It refreshes when app source changes. While agents rebuild the repository, run a production renderer instead: `bun run build`, then `bun run start`.

Electron starts the server on a free loopback port. The server has a capability for each launch. The renderer never gets the address or the capability. Chat needs a configured model provider. Storage and read APIs work without one.

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | Develop with live refresh |
| `bun run build` | Build the server bundle and the renderer |
| `bun run typecheck` | Typecheck |
| `bun run check:compiler` | Check that the React Compiler handles every component |
| `bun run native:build` | Build the Swift helpers in `native/` |
| `bun run browser:install` | Install the agent-browser engine for development |
| `bun run dist:mac` | Build a macOS app (also `dist:mac:arm64`, `dist:mac:x64`) |
| `bun run dist:win`, `dist:linux` | Build for Windows or Linux |

Releases are made from the app root with `just release`. See `scripts/release/README.md`.

Google is optional. Without a build client, the build writes an empty client and the app offers setup in Connections. A client supplied at build time seeds the encrypted credential vault once. Later builds never replace a configured client. An invalid client fails the build.

## Layout

| Path | What it holds |
| --- | --- |
| `electron/` | Main process: windows, menus, IPC, browser, updater, server supervisor |
| `src/app/` | App shell, routes, sidebar |
| `src/features/` | One folder for each product area (chat, memory, automations, work, settings, and others) |
| `src/components/` | Shared UI components. Read `src/components/README.md` first |
| `src/design/`, `src/styles.css` | Tokens and shared styles |
| `src/api/`, `src/stores/`, `src/session-sync/`, `src/lib/` | Server calls, state, session sync, helpers |
| `contracts/` | Lint rules that hold the layout and UI rules |
| `native/` | Swift helpers (speech, hand capture, notifications) |
| `third_party/agent-browser/` | Pinned browser engine and its patch |

## Developer menu

The **Developer** menu exists in development and packaged builds. Diagnostics are off until you turn them on.

- **Developer Panel** (`Cmd+Shift+I`): a small panel with FPS, layout guides, recording and DevTools.
- **FPS Overlay**: Chromium frame rate, GPU raster status and GPU memory. Close DevTools first.
- **Record Performance**: reproduce the slow action, then choose **Stop Recording and Save**. A recording stops after 60 seconds. It keeps a 64 MB rolling buffer.
- **Save Last Performance Trace**: save again after a canceled or failed export.
- **Toggle DevTools** (`Cmd+Alt+I`).

A trace shows the Chromium processes and the named `arden:` timings. It does not show the server. Use the model-request diagnostics for model and provider waits. A trace can hold URLs and run details. Do not share it without care. Open it in the DevTools Performance panel.

### Agent recording

An agent can control the same recorder without a save dialog. The app opens a local HTTP endpoint on `127.0.0.1` (`electron/performance-access.cjs`). The endpoint writes its port and a private capability to `desktop-diagnostics.json` in the data folder. Send the capability as a bearer token. Never print or share its contents.

| Request | What it does |
| --- | --- |
| `GET /status` | Recorder state, process, build label and data folder |
| `POST /start` | Start a recording |
| `POST /stop` | Stop a recording |
| `POST /export` | Save the trace and return its absolute path |

Requests take no body. The endpoint cannot run JavaScript and cannot write to other paths. An agent cannot stop a recording that the person started. The 60-second limit also ends an agent recording. Export after it.
