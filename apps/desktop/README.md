# Arden desktop

The Arden app for macOS. It is an Electron client. It starts the Arden server (`@arden-hq/server`, from the engine repository) as a child process and talks to it.

## Run

You need Node.js 26 or later and Bun 1.4.4 or later. `just install` builds the engine at the commit in `.engine-pin`. To run against your own engine checkout, see `just engine local` in the root `AGENTS.md`.

```bash
just install          # from the app root
just app              # your data in ~/.arden, live refresh
just app built        # the production renderer, no dev server
just app test         # an empty profile, deleted on exit
```

`just app` installs again first when `.engine-pin` or `bun.lock` changed, and stops at once, naming the folder, when a process already holds port 5175. It builds the server bundle from the engine package, then starts Electron and Vite. Flags after the mode go to `scripts/dev.mjs`: `--background`, `--drive`, `--profile=<dir>`, `--local-relay`, `--remote-debugging-port=<n>`.

`--background` starts Arden with its server and no window, the way it is after you close the window: the Dock icon and menu bar item stay, and opening Arden shows the window. The installed app takes it as `open -g -a Arden --args --background`, when Arden is not running: `open` on a running Arden reopens it, which shows the window. A second instance started with `--background` quits and leaves the running one as it is.

Electron starts the server on a free loopback port. The server has a capability for each launch. The renderer never gets the address or the capability. Chat needs a configured model provider. Storage and read APIs work without one.

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | Develop with live refresh |
| `bun run build` | Build the server bundle and the renderer |
| `bun run typecheck` | Typecheck |
| `bun run check:compiler` | Check that the React Compiler handles every component |

`just package` builds a local macOS app directory, signed ad hoc.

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

Requests take no body. The endpoint cannot run JavaScript and cannot write to other paths. An agent cannot stop a recording that the person started. The 60-second limit also ends an agent recording. Export after it. `just drive trace start|stop` uses this endpoint.

### Driving the app

`just app test --drive` starts the app on an empty profile in the background (no window, never takes focus) with a debug port, and writes its port, flags and renderer URL to `.local/drive-apps/<pid>.json` (a stale entry never reaches another app). Several apps can run side by side: `just drive --app <pid> <command>` picks one, and with exactly one running it is used. `just drive <command>` then acts on the main window through the Chrome DevTools Protocol and prints a short result. Pictures and frames go to `.local/drive/`. Use `test` for anything that clicks; `just app dev --drive` drives your real data.

| Command | What it does |
| --- | --- |
| `status`, `stop` | Is a driven app running; quit it |
| `live browser\|terminal` | On a `--seed` app: send a scripted message through the fake model server and wait for the browser pane or the terminal drawer with Stop visible |
| `live cursor [name]` | With `just app test --seed --drive --show`, capture the native cursor tag during a seeded browser hover. The PNG goes into `.local/drive/` |
| `open chat\|task\|automation "<title>"` | Open one by its title through the app's own navigation and wait until it has rendered (a chat waits for its transcript, queued messages and approvals) |
| `touch on\|off` | Touch mode (no hover, coarse pointer, touch points) through the debug port; a background holder keeps it on across commands until `touch off` |
| `wait [gone] "<selector>"` | Wait for a visible match (or for none to be visible); fails after 30 s (60 s for `gone`) |
| `reseed` | Restart a `--seed` app on a fresh seeded profile (queued messages, approvals and questions back, touch off) and wait for them; the pid changes |
| `feedback` | Open the feedback canvas over a capture and draw two marks (a point, and an area left selected with its handles) |
| `setup` | On a `test` app: skip the welcome screens and sign-in, and open the Main Space |
| `go main`, `go space <name>`, `go settings [page]` | Navigate the way a person does |
| `run "<label>"` | Run a ⌘K palette command by its label |
| `tree` | Clickable things with refs (`e1`, `e2`…) |
| `click <text or ref>`, `hover <text or ref>`, `type <text>`, `key <combo>` | Act on the page, for example `key cmd+shift+h` |
| `text` | Visible text |
| `shot [name]` | Screenshot |
| `film <seconds> [name]` | Frames named by paint time |
| `measure <selector>` | Box and overflow for every match |
| `theme light\|dark`, `size <w>x<h>` | Theme and window size |
| `console` | Errors and warnings since the last call |
| `trace start\|stop` | The performance recorder; `stop` prints the trace path |
| `eval <js>` | Run JavaScript and print the result |
