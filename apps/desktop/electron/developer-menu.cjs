const http = require("node:http");
const { app, Menu, MenuItem, contentTracing, dialog, shell, ipcMain } = require("electron");
const fs = require("node:fs/promises");
const { rmSync, readFileSync, createReadStream, createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const path = require("node:path");
const { parseJsonText } = require("./api-response.cjs");
const { ipcContract, defineHandlers } = require("./ipc-contract.cjs");
const { errorText, fieldOf } = require("./unknown.cjs");

/**
 * @param {{ dataRoot: string, buildLabel: string, recorder: ReturnType<typeof installDeveloperMenu> }} options
 */
async function startPerformanceAccess({ dataRoot, buildLabel, recorder }) {
  const identity = { pid: process.pid, build: buildLabel, dataRoot };
  const capability = randomBytes(32).toString("hex");
  const expectedAuthorization = Buffer.from(`Bearer ${capability}`);
  const discoveryPath = path.join(dataRoot, "desktop-diagnostics.json");
  const server = http.createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    /** @param {number} status @param {object} value */
    const send = (status, value) => {
      response.writeHead(status);
      response.end(JSON.stringify({ ...value, identity }));
    };
    const authorization = Buffer.from(request.headers.authorization ?? "");
    if (
      request.headers.origin !== undefined ||
      authorization.length !== expectedAuthorization.length ||
      !timingSafeEqual(authorization, expectedAuthorization)
    ) {
      send(403, { error: "Desktop diagnostics capability required." });
      request.resume();
      return;
    }
    if (
      request.headers["transfer-encoding"] ||
      Number(request.headers["content-length"] ?? 0) !== 0
    ) {
      send(400, { error: "Desktop diagnostic commands do not accept a body." });
      request.resume();
      return;
    }
    try {
      if (request.method === "GET" && request.url === "/status") send(200, recorder.state());
      else if (request.method === "POST" && request.url === "/start")
        send(200, await recorder.record("start"));
      else if (request.method === "POST" && request.url === "/stop")
        send(200, await recorder.record("stop"));
      else if (request.method === "POST" && request.url === "/export")
        send(200, await recorder.export(path.join(dataRoot, "diagnostics")));
      else send(404, { error: "Unknown desktop diagnostic command." });
    } catch (error) {
      send(409, { error: errorText(error) });
    }
  });
  server.maxHeadersCount = 16;
  server.headersTimeout = 5_000;
  server.requestTimeout = 5_000;
  server.keepAliveTimeout = 1_000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(undefined);
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No diagnostics address.");
  try {
    await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
    await fs.rm(discoveryPath, { force: true });
    await fs.writeFile(discoveryPath, JSON.stringify({ port: address.port, capability }), {
      flag: "wx",
      mode: 0o600
    });
  } catch (error) {
    server.close();
    throw error;
  }
  return () => {
    server.close();
    server.closeAllConnections();
    try {
      if (fieldOf(parseJsonText(readFileSync(discoveryPath, "utf8")), "capability") === capability)
        rmSync(discoveryPath, { force: true });
    } catch {}
  };
}

/** @param {{ app: Pick<typeof import("electron").app, "once">, dataRoot: string, buildLabel: string, recorder: ReturnType<typeof installDeveloperMenu> }} options */
function installPerformanceAccess({ app: electronApp, ...options }) {
  let quitting = false;
  /** @type {(() => void) | undefined} */
  let close;
  electronApp.once("will-quit", () => {
    quitting = true;
    close?.();
  });
  void startPerformanceAccess(options)
    .then((stop) => {
      close = stop;
      if (quitting) close();
    })
    .catch((error) => console.error("[arden diagnostics] local access unavailable", error));
}

const RECORDING_OWNER = Object.freeze({ menu: "menu", agent: "agent" });
const RECORD_ACTION = Object.freeze({ start: "start", stop: "stop" });
const DEVELOPER_COMMAND = Object.freeze({
  fps: "fps",
  record: "record",
  save: "save",
  devtools: "devtools"
});

/**
 * @param {import("electron").Menu} menu
 * @param {string} id
 */
function declaredItem(menu, id) {
  const item = menu.getMenuItemById(id);
  if (item === null) throw new Error(`The developer menu declares no "${id}" item`);
  return item;
}

/**
 * @param {{
 *   getWindow: () => import("electron").BrowserWindow | null,
 *   assertTrustedSender: (event: import("electron").IpcMainInvokeEvent | import("electron").IpcMainEvent) => void,
 * }} options
 */
function installDeveloperMenu({ getWindow, assertTrustedSender }) {
  /** @type {import("electron").WebContents | undefined} */
  let fpsContents;
  let recording = false;
  /** @type {"menu" | "agent" | undefined} */
  let recordingOwner;
  let traceBusy = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let stopTimer;
  /** @type {string | undefined} */
  let lastTrace;
  app.once("will-quit", () => {
    clearTimeout(stopTimer);
    if (lastTrace) rmSync(lastTrace, { force: true });
  });

  const state = () => ({
    fps: Boolean(fpsContents),
    fpsBusy: !fpsItem.enabled,
    recording,
    traceBusy,
    hasTrace: Boolean(lastTrace)
  });
  const publish = () => {
    const win = getWindow();
    if (win && !win.isDestroyed())
      win.webContents.send(ipcContract.developer.onState.channel, state());
  };

  /** @param {unknown} error */
  const report = (error) => dialog.showErrorBox("Developer tools", errorText(error));
  /** @param {() => Promise<unknown>} action */
  const run = (action) => {
    void action().catch(report);
  };
  const contents = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error("Open the Arden window first.");
    return win.webContents;
  };

  /** @param {boolean} show */
  async function setFPS(show) {
    if (!fpsItem.enabled) return;
    fpsItem.enabled = false;
    publish();
    try {
      if (!show) {
        if (fpsContents && !fpsContents.isDestroyed() && fpsContents.debugger.isAttached()) {
          await fpsContents.debugger.sendCommand("Overlay.setShowFPSCounter", { show: false });
          fpsContents.debugger.detach();
        }
        fpsContents = undefined;
        fpsItem.checked = false;
        return;
      }
      const target = contents();
      if (target.isDevToolsOpened())
        throw new Error("Close DevTools before enabling the FPS overlay.");
      if (target.debugger.isAttached())
        throw new Error("Another debugger is attached to this window.");
      target.debugger.attach("1.3");
      fpsContents = target;
      const detached = () => {
        target.debugger.removeListener("detach", detached);
        target.removeListener("destroyed", detached);
        if (fpsContents !== target) return;
        fpsContents = undefined;
        fpsItem.checked = false;
        publish();
      };
      target.debugger.once("detach", detached);
      target.once("destroyed", detached);
      await target.debugger.sendCommand("Overlay.setShowFPSCounter", { show: true });
      fpsItem.checked = true;
    } catch (error) {
      if (fpsContents && !fpsContents.isDestroyed() && fpsContents.debugger.isAttached())
        fpsContents.debugger.detach();
      fpsContents = undefined;
      fpsItem.checked = false;
      throw error;
    } finally {
      fpsItem.enabled = true;
      publish();
    }
  }

  function updateTraceMenu() {
    recordItem.label = recording
      ? "Stop Recording and Save…"
      : "Record Performance (60 seconds max)";
    recordItem.enabled = !traceBusy;
    developerItem.label = recording ? "Developer — Recording" : "Developer";
    saveItem.enabled = Boolean(lastTrace) && !traceBusy && !recording;
    Menu.setApplicationMenu(Menu.getApplicationMenu() ?? menu);
    publish();
  }

  async function saveTrace() {
    if (!lastTrace) return;
    const result = await dialog.showSaveDialog({
      title: "Save performance trace",
      defaultPath: `arden-performance-${new Date().toISOString().replaceAll(":", "-")}.json`,
      filters: [{ name: "Performance trace", extensions: ["json"] }]
    });
    if (result.canceled || !result.filePath) return;
    if (path.resolve(result.filePath) !== path.resolve(lastTrace))
      await fs.copyFile(lastTrace, result.filePath);
    shell.showItemInFolder(result.filePath);
  }

  /** @param {{ owner: "menu" | "agent", start: boolean, save?: boolean }} options */
  async function changeRecording({ owner, start, save = owner === RECORDING_OWNER.menu }) {
    if (traceBusy) throw new Error("Performance recorder is busy. Try again shortly.");
    if (recording && recordingOwner !== owner)
      throw new Error(`A ${recordingOwner} performance recording is already running.`);
    if (recording === start) return;
    traceBusy = true;
    updateTraceMenu();
    try {
      if (!start) {
        clearTimeout(stopTimer);
        const trace = await contentTracing.stopRecording();
        recording = false;
        recordingOwner = undefined;
        const previous = lastTrace;
        lastTrace = trace;
        updateTraceMenu();
        if (previous) await fs.rm(previous, { force: true });
        if (save) await saveTrace();
      } else {
        contents();
        await contentTracing.startRecording({
          recording_mode: "record-continuously",
          trace_buffer_size_in_kb: 65536,
          included_categories: [
            "devtools.timeline",
            "v8.execute",
            "blink.user_timing",
            "latencyInfo",
            "cc",
            "gpu",
            "disabled-by-default-devtools.timeline",
            "disabled-by-default-v8.cpu_profiler"
          ]
        });
        recording = true;
        recordingOwner = owner;
        stopTimer = setTimeout(() => run(() => changeRecording({ owner, start: false })), 60_000);
        stopTimer.unref();
      }
    } finally {
      traceBusy = false;
      updateTraceMenu();
    }
  }

  async function toggleRecording() {
    await changeRecording({ owner: recordingOwner ?? "menu", start: !recording, save: true });
  }

  const submenu = Menu.buildFromTemplate([
    {
      label: "Developer Panel",
      accelerator: "CommandOrControl+Shift+I",
      click: () => run(async () => contents().send(ipcContract.developer.onTogglePanel.channel))
    },
    {
      id: "developer-fps",
      label: "FPS Overlay",
      type: "checkbox",
      click: (item) => run(() => setFPS(item.checked))
    },
    { type: "separator" },
    {
      id: "developer-record",
      label: "Record Performance (60 seconds max)",
      click: () => run(toggleRecording)
    },
    {
      id: "developer-save",
      label: "Save Last Performance Trace…",
      enabled: false,
      click: () =>
        run(async () => {
          traceBusy = true;
          updateTraceMenu();
          try {
            await saveTrace();
          } finally {
            traceBusy = false;
            updateTraceMenu();
          }
        })
    },
    { type: "separator" },
    {
      label: "Toggle DevTools",
      accelerator: "Alt+CommandOrControl+I",
      click: () =>
        run(async () => {
          await setFPS(false);
          contents().toggleDevTools();
        })
    }
  ]);
  const fpsItem = declaredItem(submenu, "developer-fps");
  const recordItem = declaredItem(submenu, "developer-record");
  const saveItem = declaredItem(submenu, "developer-save");
  const menu =
    Menu.getApplicationMenu() ??
    Menu.buildFromTemplate([
      { role: "appMenu" },
      { role: "fileMenu" },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" }
    ]);
  /** @param {import("electron").Menu} parent */
  function clearDefaultDevToolsShortcut(parent) {
    for (const item of parent.items) {
      if (/** @type {string | undefined} */ (item.role) === "toggledevtools") {
        item.accelerator = null;
        item.registerAccelerator = false;
      }
      if (item.submenu) clearDefaultDevToolsShortcut(item.submenu);
    }
  }
  clearDefaultDevToolsShortcut(menu);
  const developerItem = new MenuItem({ label: "Developer", submenu });
  menu.append(developerItem);
  Menu.setApplicationMenu(menu);

  /** @param {import("electron").IpcMainInvokeEvent | import("electron").IpcMainEvent} event */
  function authorize(event) {
    assertTrustedSender(event);
    if (event.sender !== contents())
      throw new Error("Developer tools are only available in the main window.");
  }
  defineHandlers(
    ipcMain,
    ipcContract.developer,
    {
      state: () => state(),
      command: async (_event, command) => {
        switch (command) {
          case DEVELOPER_COMMAND.fps:
            await setFPS(!fpsContents);
            break;
          case DEVELOPER_COMMAND.record:
            await toggleRecording();
            break;
          case DEVELOPER_COMMAND.save:
            if (traceBusy || recording) break;
            traceBusy = true;
            updateTraceMenu();
            try {
              await saveTrace();
            } finally {
              traceBusy = false;
              updateTraceMenu();
            }
            break;
          case DEVELOPER_COMMAND.devtools:
            await setFPS(false);
            contents().toggleDevTools();
            break;
          default:
            throw new Error("Unknown developer command.");
        }
        return state();
      }
    },
    { developer: authorize }
  );
  const recorder = {
    /** @param {{ dataRoot: string, buildLabel: string }} options @returns {void} */
    enableAgentAccess: (options) => {
      installPerformanceAccess({ app, ...options, recorder });
    },
    state: () => ({ ...state(), owner: recordingOwner ?? null }),
    /** @param {"start" | "stop"} action */
    record: async (action) => {
      await changeRecording({
        owner: RECORDING_OWNER.agent,
        start: action === RECORD_ACTION.start
      });
      return { ...state(), owner: recordingOwner ?? null };
    },
    /** @param {string} directory */
    export: async (directory) => {
      if (traceBusy || recording)
        throw new Error("Stop the performance recording before exporting.");
      if (!lastTrace)
        throw new Error("No performance trace is available. Start a recording first.");
      traceBusy = true;
      updateTraceMenu();
      const filePath = path.join(directory, `performance-${randomUUID()}.json`);
      try {
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        await pipeline(
          createReadStream(lastTrace),
          createWriteStream(filePath, { flags: "wx", mode: 0o600 })
        );
        return { path: filePath };
      } catch (error) {
        await fs.rm(filePath, { force: true });
        throw error;
      } finally {
        traceBusy = false;
        updateTraceMenu();
      }
    }
  };
  return recorder;
}

module.exports = { installDeveloperMenu };
