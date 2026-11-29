const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createInterface } = require("node:readline");
const {
  errorMessage,
  errorText,
  fieldOf,
  isOneOf,
  isRecord,
  parseJsonText
} = require("./unknown.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

const MAX_SIDE = 1600;
const WATCH_RESTART_MS = 5_000;
const BOTH_COMMAND_SHORTCUT = "Shift+BothCommand";
const HAND_CAPTURE_KIND = Object.freeze({
  captured: "captured",
  permissionNeeded: "permission-needed",
  noWindow: "no-window",
  failed: "failed"
});
const WATCH_SIGNAL = Object.freeze({
  ready: "ready",
  down: "down",
  up: "up",
  unavailable: "unavailable"
});
const WATCH_SIGNALS = new Set(Object.values(WATCH_SIGNAL));
const FRONT_WINDOW_KIND = Object.freeze({ window: "window" });

/** @typedef {"granted" | "denied" | "notDetermined" | "unavailable"} ScreenAccess */
/** @typedef {"ready" | "down" | "up" | "unavailable"} WatchSignal */
/** @typedef {{ windowId: number, appName: string }} FrontWindow */
/**
 * @typedef {{ kind: "captured", image: { mediaType: "image/jpeg", data: string }, appName: string }
 *   | { kind: "permission-needed", access: ScreenAccess }
 *   | { kind: "no-window" }
 *   | { kind: "failed", reason: string }} HandCaptureResult
 */

/** @param {string} line @returns {WatchSignal | undefined} */
function parseWatchLine(line) {
  const word = line.trim();
  return isOneOf(WATCH_SIGNALS, word) ? word : undefined;
}

/** @param {unknown} value @returns {FrontWindow | undefined} */
function parseFrontWindow(value) {
  if (!isRecord(value) || fieldOf(value, "kind") !== FRONT_WINDOW_KIND.window) return undefined;
  const windowId = fieldOf(value, "windowId");
  const appName = fieldOf(value, "appName");
  if (typeof windowId !== "number" || !Number.isInteger(windowId) || windowId <= 0)
    return undefined;
  return { windowId, appName: typeof appName === "string" ? appName : "" };
}

/** @type {ReadonlyMap<string, ScreenAccess>} */
const SCREEN_ACCESS_BY_STATUS = new Map([
  ["granted", "granted"],
  ["denied", "denied"],
  ["restricted", "denied"],
  ["not-determined", "notDetermined"]
]);

/** @param {string} status @returns {ScreenAccess} */
function screenAccessOf(status) {
  return SCREEN_ACCESS_BY_STATUS.get(status) ?? "unavailable";
}

/** @param {string} file @param {string[]} args */
const run = (file, args) => promisify(execFile)(file, args, { timeout: 8_000, maxBuffer: 1 << 20 });

/** @param {string} message */
const warn = (message) => console.warn(`[arden hand-capture] ${message}`);

/**
 * @param {{
 *   binary: string,
 *   systemPreferences: Pick<import("electron").SystemPreferences, "getMediaAccessStatus">,
 *   onPressed: () => void,
 *   globalShortcut?: Pick<import("electron").GlobalShortcut, "register" | "unregister">,
 * }} options
 */
function createHandCapture({ binary, systemPreferences, onPressed, globalShortcut }) {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let watcher;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let restart;
  let disposed = false;
  let shortcut = BOTH_COMMAND_SHORTCUT;
  /** @type {string | null} */
  let registeredAccelerator = null;

  /** @returns {ScreenAccess} */
  const screenAccess = () => screenAccessOf(systemPreferences.getMediaAccessStatus("screen"));

  const watch = () => {
    if (disposed || watcher || shortcut !== BOTH_COMMAND_SHORTCUT) return;
    const child = spawn(binary, ["--watch"], { stdio: ["pipe", "pipe", "ignore"] });
    watcher = child;
    let ready = false;
    if (child.stdout)
      createInterface({ input: child.stdout }).on("line", (line) => {
        const signal = parseWatchLine(line);
        if (signal === WATCH_SIGNAL.ready) ready = true;
        else if (signal === WATCH_SIGNAL.down) onPressed();
        else if (signal === WATCH_SIGNAL.unavailable) warn("the modifier monitor is unavailable");
      });
    child.on("error", (error) => warn(`helper failed: ${error.message}`));
    child.on("exit", () => {
      if (watcher !== child) return;
      watcher = undefined;
      if (disposed || !ready) return;
      restart = setTimeout(watch, WATCH_RESTART_MS);
    });
  };

  const stopWatching = () => {
    clearTimeout(restart);
    const child = watcher;
    watcher = undefined;
    child?.stdin?.end();
    child?.kill();
  };

  const releaseAccelerator = () => {
    if (registeredAccelerator !== null) globalShortcut?.unregister(registeredAccelerator);
    registeredAccelerator = null;
  };

  /** @param {string} next @returns {boolean} */
  const setShortcut = (next) => {
    if (next === shortcut && (next !== BOTH_COMMAND_SHORTCUT || watcher)) return true;
    releaseAccelerator();
    stopWatching();
    shortcut = next;
    if (next === "") return true;
    if (next === BOTH_COMMAND_SHORTCUT) {
      watch();
      return true;
    }
    if (!globalShortcut) return false;
    try {
      if (!globalShortcut.register(next, onPressed)) return false;
    } catch (error) {
      warn(`could not bind ${next}: ${errorMessage(error)}`);
      return false;
    }
    registeredAccelerator = next;
    return true;
  };

  /** @returns {Promise<ScreenAccess>} */
  const requestScreenAccess = async () => {
    try {
      await run(binary, ["--request-screen-access"]);
    } catch (error) {
      warn(`screen access request failed: ${errorMessage(error)}`);
    }
    return screenAccess();
  };

  /** @returns {Promise<HandCaptureResult>} */
  const capture = async () => {
    const access = screenAccess();
    if (access !== "granted") {
      if (access === "notDetermined") await requestScreenAccess();
      return { kind: "permission-needed", access: screenAccess() };
    }
    /** @type {FrontWindow | undefined} */
    let front;
    try {
      const { stdout } = await run(binary, ["--front-window"]);
      front = parseFrontWindow(parseJsonText(stdout));
    } catch (error) {
      return { kind: "failed", reason: errorText(error) };
    }
    if (!front) return { kind: "no-window" };
    const file = path.join(os.tmpdir(), `arden-hand-${randomUUID()}.jpg`);
    try {
      await run("/usr/sbin/screencapture", [
        "-l",
        String(front.windowId),
        "-x",
        "-o",
        "-t",
        "jpg",
        file
      ]);
      await run("/usr/bin/sips", ["-Z", String(MAX_SIDE), "-s", "formatOptions", "80", file]);
      const data = (await fs.readFile(file)).toString("base64");
      return { kind: "captured", image: { mediaType: "image/jpeg", data }, appName: front.appName };
    } catch (error) {
      return { kind: "failed", reason: errorText(error) };
    } finally {
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  };

  return {
    start: watch,
    capture,
    screenAccess,
    requestScreenAccess,
    setShortcut,
    /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.handCapture>} trust */
    registerIpc(ipcMain, trust) {
      defineHandlers(
        ipcMain,
        ipc.handCapture,
        {
          setShortcut: (_event, value) => typeof value === "string" && setShortcut(value)
        },
        trust
      );
    },
    dispose() {
      disposed = true;
      releaseAccelerator();
      stopWatching();
    }
  };
}

/**
 * @param {{
 *   app: import("electron").App,
 *   systemPreferences: import("electron").SystemPreferences,
 *   globalShortcut: import("electron").GlobalShortcut,
 *   handNote: ReturnType<typeof import("./hand-note-window.cjs").createHandNoteWindow>,
 * }} deps
 */
function createHandCaptureHost({ app, systemPreferences, globalShortcut, handNote }) {
  const { randomUUID } = require("node:crypto");
  const { formatBytes } = require("./vendor/std.cjs");
  const { nativeHelper } = require("./native-helpers.ts");
  const handCapture = createHandCapture({
    binary: nativeHelper("hand-capture", { packaged: app.isPackaged }),
    systemPreferences,
    globalShortcut,
    onPressed: () => {
      void handCapture.capture().then((result) => {
        let desc = "no-window";
        if (result.kind === HAND_CAPTURE_KIND.captured) {
          const size = formatBytes(Math.round((result.image.data.length * 3) / 4));
          desc = `captured: ${result.appName || "unknown app"}, ${size}`;
        } else if (result.kind === HAND_CAPTURE_KIND.permissionNeeded) {
          desc = `permission-needed: screen recording ${result.access}`;
        } else if (result.kind === HAND_CAPTURE_KIND.failed) {
          desc = `failed: ${result.reason}`;
        }
        console.info(`[arden hand-capture] ${desc}`);
        if (result.kind === HAND_CAPTURE_KIND.captured)
          handNote.present({
            kind: HAND_CAPTURE_KIND.captured,
            captureId: randomUUID(),
            image: result.image,
            appName: result.appName
          });
        else if (result.kind === HAND_CAPTURE_KIND.permissionNeeded)
          handNote.present({ kind: HAND_CAPTURE_KIND.permissionNeeded, access: result.access });
      });
    }
  });
  return handCapture;
}

module.exports = {
  HAND_CAPTURE_KIND,
  createHandCaptureHost,
  screenAccessOf
};
