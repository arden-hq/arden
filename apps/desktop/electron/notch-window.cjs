const path = require("node:path");
const { spawn } = require("node:child_process");
const { app, globalShortcut } = require("electron");
const { nativeHelper } = require("./native-helpers.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");

// The page draws the black shape inside this box; the rest stays transparent
// and lets clicks through.
// Wide enough for the widest card (the chat, 480) with its corners and its unseen margin.
const WINDOW_WIDTH = 600;
const WINDOW_HEIGHT = 440;
const NOTCH_WIDTH = 185;
/**
 * Above the menu bar. boring.notch puts its panel at `.mainMenu + 3`
 * (`BoringNotchWindow.swift`); this is the same level. To go back: `{ level: "screen-saver", relative: 0 }`.
 * @type {{ level: "main-menu" | "screen-saver", relative: number }}
 */
const WINDOW_LEVEL = { level: "main-menu", relative: 3 };
/** The menu bar's height on a display that reports no inset (hidden menu bar, non-macOS). */
const MENU_BAR_HEIGHT = 33;

/**
 * Where the window sits on a display, and the hardware notch the page draws around.
 * @param {Pick<import("electron").Display, "bounds" | "workArea">} display
 */
function notchPlacement({ bounds, workArea }) {
  const inset = workArea.y - bounds.y;
  return {
    bounds: {
      x: Math.round(bounds.x + (bounds.width - WINDOW_WIDTH) / 2),
      y: bounds.y,
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT
    },
    geometry: { notchWidth: NOTCH_WIDTH, notchHeight: inset > 0 ? inset : MENU_BAR_HEIGHT }
  };
}

/**
 * @param {{
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   screen: import("electron").Screen,
 *   url: string,
 *   openChat: (sessionId: string) => void,
 * }} options
 */
/**
 * What to do with the notch window for the owner's setting: with the setting off there is
 * no window at all.
 * @param {{ shown: boolean, exists: boolean }} state
 * @returns {"create" | "destroy" | "keep"}
 */
function notchWindowStep({ shown, exists }) {
  if (shown === exists) return "keep";
  return shown ? "create" : "destroy";
}

function createNotchWindow({ BrowserWindow, screen, url, openChat }) {
  /** @type {import("electron").BrowserWindow | null} */
  let notchWindow = null;
  let escapeClaimed = false;
  /** The helper that ticks the trackpad; it runs while the notch window exists. */
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let haptic;

  const startHaptic = () => {
    if (process.platform !== "darwin" || haptic) return;
    const child = spawn(nativeHelper("notch-haptic", { packaged: app.isPackaged }), [], {
      stdio: ["pipe", "ignore", "ignore"]
    });
    haptic = child;
    // A missing helper or one that dies only loses the tick.
    child.on("error", () => {
      if (haptic === child) haptic = undefined;
    });
    child.on("exit", () => {
      if (haptic === child) haptic = undefined;
    });
    child.stdin?.on("error", () => undefined);
  };
  const stopHaptic = () => {
    haptic?.stdin?.end();
    haptic = undefined;
  };

  const releaseEscape = () => {
    if (!escapeClaimed) return;
    globalShortcut.unregister("Escape");
    escapeClaimed = false;
  };

  // The window takes the keyboard only while the owner types in one of its fields.
  /** @param {boolean} typing */
  function setTyping(typing) {
    const win = notchWindow;
    if (!win || win.isDestroyed()) return;
    if (!typing) {
      releaseEscape();
      if (win.isFocused()) win.blur();
      win.setFocusable(false);
      return;
    }
    win.setFocusable(true);
    win.focus();
    win.webContents.focus();
    // AppKit consumes Esc before a panel's page sees it: claim it while a field has the keys.
    if (!escapeClaimed)
      escapeClaimed = globalShortcut.register("Escape", () => {
        if (notchWindow && !notchWindow.isDestroyed())
          notchWindow.webContents.send(ipc.notch.onCancel.channel);
      });
  }

  function place() {
    if (!notchWindow || notchWindow.isDestroyed()) return;
    const { bounds, geometry } = notchPlacement(screen.getPrimaryDisplay());
    notchWindow.setBounds(bounds);
    notchWindow.webContents.send(ipc.notch.onGeometry.channel, geometry);
  }

  function start() {
    if (notchWindow && !notchWindow.isDestroyed()) return;
    const win = new BrowserWindow({
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      // It never takes the keyboard from the app the owner is in.
      focusable: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      fullscreenable: false,
      hasShadow: false,
      // Without this macOS moves a new window down to the work area, under the menu bar.
      enableLargerThanScreen: true,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: ardenWindowArguments("ardenDesktop"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    });
    notchWindow = win;
    win.setAlwaysOnTop(true, WINDOW_LEVEL.level, WINDOW_LEVEL.relative);
    // Over fullscreen apps and every Space, without dropping the Dock icon
    // (see quick-window.cjs for why skipTransformProcessType is load-bearing).
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    });
    // Clicks pass to the app below until the page says the pointer is on the shape.
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("did-finish-load", () => {
      win.setIgnoreMouseEvents(true, { forward: true });
      win.showInactive();
      // Placed after it shows: bounds set on a hidden window are clamped to the work area.
      place();
    });
    screen.on("display-metrics-changed", place);
    screen.on("display-added", place);
    screen.on("display-removed", place);
    startHaptic();
    win.on("closed", () => {
      stopHaptic();
      releaseEscape();
      notchWindow = null;
      screen.removeListener("display-metrics-changed", place);
      screen.removeListener("display-added", place);
      screen.removeListener("display-removed", place);
    });
    void win.loadURL(url);
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.notch>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.notch,
      {
        setShown: (_event, shown) => {
          const exists = notchWindow !== null && !notchWindow.isDestroyed();
          const step = notchWindowStep({ shown: shown === true, exists });
          if (step === "create") start();
          else if (step === "destroy") notchWindow?.destroy();
        },
        setHit: (event, overShape) => {
          if (!notchWindow || notchWindow.isDestroyed()) return;
          if (event.sender !== notchWindow.webContents) return;
          if (overShape === true) notchWindow.setIgnoreMouseEvents(false);
          else notchWindow.setIgnoreMouseEvents(true, { forward: true });
        },
        tick: (event) => {
          if (event.sender === notchWindow?.webContents) haptic?.stdin?.write("tick\n");
        },
        setTyping: (event, typing) => {
          if (event.sender === notchWindow?.webContents) setTyping(typing === true);
        },
        // Another Arden window has the keyboard: the app already shows the news itself.
        inFront: () =>
          BrowserWindow.getAllWindows().some((win) => win !== notchWindow && win.isFocused()),
        openChat: (_event, sessionId) => {
          if (typeof sessionId !== "string" || sessionId.length === 0) return;
          openChat(sessionId);
        }
      },
      trust
    );
  }

  return { current: () => notchWindow, registerIpc };
}

module.exports = { createNotchWindow, notchPlacement, notchWindowStep };
