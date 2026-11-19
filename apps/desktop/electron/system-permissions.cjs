const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { pathToFileURL } = require("node:url");
const { ipcContract, defineHandlers } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { isWithin } = require("./vendor/std.cjs");
const { fieldOf, isRecord } = require("./unknown.cjs");
const { nativeHelper } = require("./native-helpers.cjs");

const PRIVACY = "x-apple.systempreferences:com.apple.preference.security?";
/** @type {Readonly<Record<PermissionId, string>>} */
const PANES = Object.freeze({
  files: `${PRIVACY}Privacy_FilesAndFolders`,
  fullDiskAccess: `${PRIVACY}Privacy_AllFiles`,
  screenRecording: `${PRIVACY}Privacy_ScreenCapture`,
  notifications: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  location: `${PRIVACY}Privacy_LocationServices`,
  microphone: `${PRIVACY}Privacy_Microphone`
});

/** @typedef {import("./ipc-payloads.cjs").SystemPermissionId} PermissionId */
const GUIDES = Object.freeze({
  fullDiskAccess: { list: "Full Disk Access" },
  screenRecording: { list: "Screen Recording" }
});
/** @typedef {keyof typeof GUIDES} GuidedPermissionId */
/** @type {Readonly<Record<FolderId, string>>} */
const FOLDERS = Object.freeze({
  desktop: "Desktop",
  documents: "Documents",
  downloads: "Downloads"
});
/** @typedef {import("./ipc-payloads.cjs").GuardedFolderId} FolderId */
/**
 * `notDetermined`: macOS hasn't answered yet, so listing the folder would show
 * its prompt; only an explicit ask does that. `missing`: no such folder.
 * @typedef {Exclude<import("./ipc-payloads.cjs").GuardedFolderStatus, "asking">} FolderAccess
 */
const FULL_DISK_PROBES = ["Library/Safari", "Library/Mail", "Library/Messages"];
/**
 * @typedef {{ kind: "packaged" | "development", name: string, bundlePath: string }
 *   | { kind: "unavailable", name: string }} PermissionOwner
 */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {{ sender: import("electron").WebContents, senderFrame: import("electron").WebFrameMain | null }} SenderEvent */

/** @param {unknown} value @returns {PermissionId} */
function permissionId(value) {
  if (typeof value !== "string" || !Object.hasOwn(PANES, value))
    throw new Error("Invalid permission");
  return /** @type {PermissionId} */ (value);
}

/**
 * @param {{ executable: string, packaged: boolean }} options
 * @returns {PermissionOwner}
 */
function resolvePermissionOwner({ executable, packaged }) {
  try {
    const resolved = fs.realpathSync(executable);
    let candidate = path.dirname(resolved);
    while (candidate !== path.dirname(candidate)) {
      if (candidate.endsWith(".app") && isWithin(path.join(candidate, "Contents"), resolved)) {
        return {
          kind: packaged ? "packaged" : "development",
          name: path.basename(candidate),
          bundlePath: candidate
        };
      }
      candidate = path.dirname(candidate);
    }
  } catch {}
  return { kind: "unavailable", name: "Application bundle unavailable" };
}

/** @param {unknown} value @returns {FolderId} */
function folderId(value) {
  if (typeof value !== "string" || !Object.hasOwn(FOLDERS, value))
    throw new Error("Invalid folder");
  return /** @type {FolderId} */ (value);
}

/**
 * Lists a folder: the only way macOS lets an app learn its access. EPERM is a
 * privacy refusal, EACCES the folder's own file permissions; both block Arden.
 * @param {string} target
 * @returns {Promise<"granted" | "denied" | "missing" | "unknown">}
 */
async function probe(target) {
  try {
    await fs.promises.readdir(target);
    return "granted";
  } catch (error) {
    const code = fieldOf(error, "code");
    if (code === "EPERM" || code === "EACCES") return "denied";
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    return "unknown";
  }
}

/** @param {string | undefined} file @returns {FolderId[]} */
function readAnswered(file) {
  if (!file) return [];
  try {
    /** @type {unknown} */
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    const ids = fieldOf(value, "answered");
    return Array.isArray(ids) ? ids.filter((id) => Object.hasOwn(FOLDERS, id)).map(folderId) : [];
  } catch {
    return [];
  }
}

/** @param {{ x: unknown, y: unknown, width: unknown, height: unknown }} value @returns {value is Rect} */
function isRect(value) {
  return [value.x, value.y, value.width, value.height].every(Number.isFinite);
}

const HELPER_HEIGHT = 64;
const HELPER_GAP = 8;

/**
 * @param {{ frame?: Rect, area: Rect }} placement
 */
function helperBounds({ frame, area }) {
  const height = Math.min(HELPER_HEIGHT, area.height);
  if (!frame) {
    const width = Math.min(560, area.width);
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 24),
      width,
      height
    };
  }
  const width = Math.min(Math.max(frame.width, 480), area.width);
  const x = Math.max(
    area.x,
    Math.min(frame.x + (frame.width - width) / 2, area.x + area.width - width)
  );
  const below = frame.y + frame.height + HELPER_GAP;
  const y =
    below + height <= area.y + area.height ? below : frame.y + frame.height - height - HELPER_GAP;
  return {
    x: Math.round(x),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))),
    width,
    height
  };
}

/**
 * @param {{
 *   app: Pick<import("electron").App, "isPackaged" | "on" | "off">,
 *   restart: () => void,
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   ipcMain: import("electron").IpcMain,
 *   shell: Pick<import("electron").Shell, "openExternal" | "showItemInFolder">,
 *   screen: Pick<import("electron").Screen, "getDisplayMatching" | "getDisplayNearestPoint" | "getCursorScreenPoint">,
 *   nativeImage: Pick<typeof import("electron").nativeImage, "createFromPath">,
 *   nativeTheme?: Pick<import("electron").NativeTheme, "shouldUseDarkColors" | "on" | "off">,
 *   isTrustedAppSender: (event: SenderEvent) => boolean,
 *   screenAccess?: () => import("./hand-capture.cjs").ScreenAccess,
 *   requestScreenAccess?: () => Promise<import("./hand-capture.cjs").ScreenAccess>,
 *   microphoneAccess?: () => import("./hand-capture.cjs").ScreenAccess,
 *   requestMicrophoneAccess?: () => Promise<unknown>,
 *   answeredFile?: string,
 *   notificationAccess?: () => import("./notification-access.cjs").NotificationAccess,
 *   refreshNotificationAccess?: () => Promise<void>,
 *   bundleId?: string,
 * }} options
 */
function createSystemPermissions({
  app,
  BrowserWindow,
  ipcMain,
  shell,
  screen,
  nativeImage,
  nativeTheme,
  isTrustedAppSender,
  restart,
  // Unlike Files and Full Disk Access, macOS reports Screen Recording to the app.
  screenAccess = () => "unavailable",
  requestScreenAccess = async () => "unavailable",
  // The microphone, for dictation in the composer. macOS reports it and asks for it.
  microphoneAccess = () => "unavailable",
  requestMicrophoneAccess = async () => "unavailable",
  answeredFile,
  notificationAccess = () => "unknown",
  refreshNotificationAccess = async () => {},
  bundleId
}) {
  const helperUrl = pathToFileURL(path.join(__dirname, "permission-helper/index.html")).href;
  const owner = resolvePermissionOwner({ executable: process.execPath, packaged: app.isPackaged });
  /** @type {import("electron").BrowserWindow | undefined} */
  let helper;
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let tracking;
  /** @type {import("node:readline").Interface | undefined} */
  let trackerLines;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let polling;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timeout;
  let disposed = false;
  /** @type {Promise<unknown> | undefined} */
  let opening;
  let following = false;
  /** @type {GuidedPermissionId} */
  let guiding = "fullDiskAccess";
  /** macOS has answered for these, so listing them never shows its prompt. */
  const answered = new Set(readAnswered(answeredFile));
  /** @type {Record<FolderId, FolderAccess>} */
  const folders = {
    desktop: "notDetermined",
    documents: "notDetermined",
    downloads: "notDetermined"
  };
  /** @type {FolderId | undefined} */
  let asking;
  /** @type {"granted" | "denied" | "unknown"} */
  let fullDisk = "unknown";
  /** @type {Set<GuidedPermissionId>} */
  /** Settings was opened to turn these on; macOS applies that after Arden reopens. @type {Set<GuidedPermissionId>} */
  const reopen = new Set();
  const helperBackground = () => (nativeTheme?.shouldUseDarkColors ? "#1E1E1E" : "#FCFCFC");
  const helperState = () => {
    if (!helper || helper.isDestroyed()) return "closed";
    return following ? "following" : "positioned";
  };
  const snapshot = () => {
    const mac = process.platform === "darwin";
    const screenStatus = mac ? screenAccess() : "unavailable";
    const granted = {
      fullDiskAccess: fullDisk === "granted",
      screenRecording: screenStatus === "granted"
    };
    return {
      platform: mac ? "macos" : "other",
      owner,
      permissions: [
        { id: "files", status: mac ? "unknown" : "unavailable" },
        { id: "fullDiskAccess", status: mac ? fullDisk : "unavailable" },
        { id: "screenRecording", status: screenStatus },
        { id: "notifications", status: mac ? notificationAccess() : "unavailable" },
        // Electron reports no Location state, and asking for one would prompt.
        { id: "location", status: mac ? "unknown" : "unavailable" },
        { id: "microphone", status: mac ? microphoneAccess() : "unavailable" }
      ],
      folders: mac
        ? Object.entries(FOLDERS).map(([key, name]) => {
            const id = folderId(key);
            return {
              id,
              path: path.join(os.homedir(), name),
              status: asking === id ? "asking" : folders[id]
            };
          })
        : [],
      reopen: [...reopen].filter((id) => !granted[id]),
      helper: helperState(),
      guide: { id: guiding, ...GUIDES[guiding] }
    };
  };
  const refresh = async () => {
    if (process.platform !== "darwin") return;
    const notification = refreshNotificationAccess();
    const checks = [...answered].map(async (id) => {
      const result = await probe(path.join(os.homedir(), FOLDERS[id]));
      if (result !== "unknown" && asking !== id) folders[id] = result;
    });
    /** @type {typeof fullDisk} */
    let disk = "unknown";
    for (const target of FULL_DISK_PROBES) {
      const result = await probe(path.join(os.homedir(), target));
      if (result === "granted") {
        disk = "granted";
        break;
      }
      if (result === "denied") disk = "denied";
    }
    fullDisk = disk;
    await Promise.all([...checks, notification]);
  };
  /** @param {SenderEvent} event */
  const isHelper = (event) =>
    helper &&
    !helper.isDestroyed() &&
    event.sender === helper.webContents &&
    event.senderFrame === helper.webContents.mainFrame &&
    event.senderFrame.url === helperUrl;
  /** @param {SenderEvent} event */
  const assertSender = (event) => {
    if (
      !isHelper(event) &&
      !(event.senderFrame === event.sender.mainFrame && isTrustedAppSender(event))
    ) {
      throw new Error("Untrusted permission IPC sender");
    }
  };
  const broadcast = () => {
    const value = snapshot();
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
      if (isHelper(event) || isTrustedAppSender(event))
        window.webContents.send(ipcContract.permissions.onChanged.channel, value);
    }
    return value;
  };
  const update = () => {
    void refresh()
      .catch(() => undefined)
      .then(broadcast);
  };
  const stopWatching = () => {
    clearInterval(polling);
    clearTimeout(timeout);
    polling = undefined;
    timeout = undefined;
    trackerLines?.close();
    trackerLines = undefined;
    tracking?.kill();
    tracking = undefined;
    following = false;
  };
  const close = () => {
    stopWatching();
    const previous = helper;
    helper = undefined;
    if (previous && !previous.isDestroyed()) previous.close();
    broadcast();
  };
  const watch = () => {
    polling = setInterval(update, 2000);
    timeout = setTimeout(close, 120_000);
    const binary = nativeHelper("settings-window-tracker", { packaged: app.isPackaged });
    const child = spawn(binary, [], { stdio: ["ignore", "pipe", "ignore"] });
    tracking = child;
    const fallback = () => {
      following = false;
      broadcast();
    };
    child.on("error", fallback);
    child.on("exit", fallback);
    trackerLines = createInterface({ input: child.stdout });
    trackerLines.on("line", (line) => {
      if (!helper || helper.isDestroyed() || line.length > 1024) return;
      /** @type {unknown} */
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        return;
      }
      const kind = fieldOf(value, "kind");
      if (kind === "closed") {
        close();
        return;
      }
      if (kind !== "frame" || !isRecord(value)) {
        fallback();
        return;
      }
      const frame = { x: value.x, y: value.y, width: value.width, height: value.height };
      if (!isRect(frame) || frame.width <= 0 || frame.height <= 0) return;
      const area = screen.getDisplayMatching({
        x: Math.round(frame.x),
        y: Math.round(frame.y),
        width: Math.round(frame.width),
        height: Math.round(frame.height)
      }).workArea;
      helper.setBounds(helperBounds({ frame, area }), false);
      following = true;
    });
  };
  /** @param {unknown} id */
  const open = async (id) => {
    const permission = permissionId(id);
    if (disposed || process.platform !== "darwin")
      throw new Error("macOS permissions are unavailable");
    if (permission === "screenRecording" && screenAccess() === "notDetermined") {
      await requestScreenAccess();
      return broadcast();
    }
    if (permission === "microphone" && microphoneAccess() === "notDetermined") {
      await requestMicrophoneAccess();
      return broadcast();
    }
    await shell.openExternal(
      permission === "notifications" && bundleId
        ? `${PANES.notifications}?id=${encodeURIComponent(bundleId)}`
        : PANES[permission]
    );
    if (disposed) return snapshot();
    // Files & Folders, Notifications, Location and Microphone take no dragged
    // app: macOS lists an app once it has asked (or posted).
    if (
      permission === "files" ||
      permission === "notifications" ||
      permission === "location" ||
      permission === "microphone"
    ) {
      close();
      return snapshot();
    }
    guiding = permission;
    reopen.add(permission);
    if (helper && !helper.isDestroyed()) {
      helper.setTitle(`Arden — ${GUIDES[guiding].list}`);
      helper.showInactive();
      return broadcast();
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    helper = new BrowserWindow({
      ...helperBounds({ area }),
      show: false,
      title: `Arden — ${GUIDES[guiding].list}`,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      frame: false,
      backgroundColor: helperBackground(),
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: ardenWindowArguments("permissionHelper"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    const window = helper;
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (/** @type {{ preventDefault(): void }} */ event) =>
      event.preventDefault()
    );
    window.on("closed", () => {
      if (helper === window) {
        helper = undefined;
        stopWatching();
        broadcast();
      }
    });
    try {
      await window.loadURL(helperUrl);
      if (helper !== window || window.isDestroyed()) return snapshot();
      window.showInactive();
      watch();
    } catch (error) {
      close();
      throw error;
    }
    return broadcast();
  };
  /** @param {unknown} value */
  const ask = async (value) => {
    const id = folderId(value);
    if (disposed || process.platform !== "darwin")
      throw new Error("macOS permissions are unavailable");
    if (asking) throw new Error("macOS is already asking");
    asking = id;
    broadcast();
    try {
      const result = await probe(path.join(os.homedir(), FOLDERS[id]));
      if (result === "granted" || result === "denied") {
        answered.add(id);
        if (answeredFile) {
          try {
            fs.writeFileSync(answeredFile, JSON.stringify({ answered: [...answered] }));
          } catch {}
        }
      }
      if (result !== "unknown") folders[id] = result;
    } finally {
      asking = undefined;
    }
    return broadcast();
  };
  /** @param {unknown} id */
  const guide = (id) => {
    permissionId(id);
    const request = (opening ?? Promise.resolve()).catch(() => undefined).then(() => open(id));
    opening = request;
    return request.finally(() => {
      if (opening === request) opening = undefined;
    });
  };
  const trust = {
    permissions: assertSender,
    /** @param {SenderEvent} event */
    "permission-helper": (event) => {
      if (!isHelper(event)) throw new Error("Untrusted permission helper sender");
    }
  };
  const unregisterPermissions = defineHandlers(
    ipcMain,
    ipcContract.permissions,
    {
      status: async () => {
        await refresh();
        return snapshot();
      },
      recheck: async () => {
        await refresh();
        return broadcast();
      },
      guide: (_event, id) => guide(id),
      ask: (_event, id) => ask(id),
      reopen: () => restart(),
      dismiss: () => {
        close();
        return snapshot();
      }
    },
    trust
  );
  const unregisterHelper = defineHandlers(
    ipcMain,
    ipcContract.permissionHelper,
    {
      reveal: (event) => {
        if (!isHelper(event) || owner.kind === "unavailable")
          throw new Error("No permission bundle to reveal");
        shell.showItemInFolder(owner.bundlePath);
      },
      drag: (event) => {
        if (owner.kind === "unavailable") return;
        try {
          const icon = nativeImage.createFromPath(
            path.join(__dirname, "icons/arden-icon-composer-1024.png")
          );
          event.sender.startDrag({
            file: owner.bundlePath,
            icon: icon.resize({ width: 64, height: 64 })
          });
        } catch {
          event.sender.send(ipcContract.permissionHelper.onDragFailed.channel);
        }
      }
    },
    trust
  );
  // The window paints before its page: match the card's own light/dark background
  // (style.css) so it never flashes the other theme.
  const repaint = () => {
    if (helper && !helper.isDestroyed()) helper.setBackgroundColor(helperBackground());
  };
  nativeTheme?.on("updated", repaint);
  app.on("activate", update);
  app.on("browser-window-focus", update);
  return {
    snapshot,
    guide,
    dispose() {
      disposed = true;
      close();
      nativeTheme?.off("updated", repaint);
      app.off("activate", update);
      app.off("browser-window-focus", update);
      unregisterPermissions();
      unregisterHelper();
    }
  };
}

module.exports = { createSystemPermissions, resolvePermissionOwner };
