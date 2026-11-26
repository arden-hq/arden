const path = require("node:path");
const { app, globalShortcut } = require("electron");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { notchDecisionHandlers } = require("./notch-decisions.cjs");
const { FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON } = require("./quick-window.cjs");

const WINDOW_WIDTH = 600;
const WINDOW_HEIGHT = 440;
const NOTCH_WIDTH = 185;
/** @type {{ level: "main-menu" | "screen-saver", relative: number }} */
const WINDOW_LEVEL = { level: "main-menu", relative: 3 };
const MENU_BAR_HEIGHT = 33;

/** @param {Pick<import("electron").Display, "bounds" | "workArea">} display */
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

const NOTCH_WINDOW_STEP = Object.freeze({ create: "create", destroy: "destroy", keep: "keep" });

/**
 * @param {{ shown: boolean, exists: boolean }} state
 * @returns {(typeof NOTCH_WINDOW_STEP)[keyof typeof NOTCH_WINDOW_STEP]}
 */
function notchWindowStep({ shown, exists }) {
  if (shown === exists) return NOTCH_WINDOW_STEP.keep;
  return shown ? NOTCH_WINDOW_STEP.create : NOTCH_WINDOW_STEP.destroy;
}

/**
 * @param {{
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   screen: import("electron").Screen,
 *   url: string,
 *   openChat: (sessionId: string) => void,
 *   getMainWindow: () => import("electron").BrowserWindow | null,
 * }} options
 */
function createNotchWindow({ BrowserWindow, screen, url, openChat, getMainWindow }) {
  /** @type {import("electron").BrowserWindow | null} */
  let notchWindow = null;
  let escapeClaimed = false;
  const releaseEscape = () => {
    if (!escapeClaimed) return;
    globalShortcut.unregister("Escape");
    escapeClaimed = false;
  };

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
      type: "panel",
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      fullscreenable: false,
      hasShadow: false,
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
    win.setVisibleOnAllWorkspaces(true, FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON);
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("did-finish-load", () => {
      win.setIgnoreMouseEvents(true, { forward: true });
      win.showInactive();
      place();
    });
    screen.on("display-metrics-changed", place);
    screen.on("display-added", place);
    screen.on("display-removed", place);
    win.on("closed", () => {
      releaseEscape();
      notchWindow = null;
      screen.removeListener("display-metrics-changed", place);
      screen.removeListener("display-added", place);
      screen.removeListener("display-removed", place);
    });
    void win.loadURL(url);
  }

  const decisions = notchDecisionHandlers({
    notchContents: () => notchWindow?.webContents,
    getMainWindow
  });

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.notch>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.notch,
      {
        setShown: (_event, shown) => {
          const exists = notchWindow !== null && !notchWindow.isDestroyed();
          const step = notchWindowStep({ shown: shown === true, exists });
          if (step === NOTCH_WINDOW_STEP.create) start();
          else if (step === NOTCH_WINDOW_STEP.destroy) notchWindow?.destroy();
        },
        setHit: (event, overShape) => {
          if (!notchWindow || notchWindow.isDestroyed()) return;
          if (event.sender !== notchWindow.webContents) return;
          if (overShape === true) notchWindow.setIgnoreMouseEvents(false);
          else notchWindow.setIgnoreMouseEvents(true, { forward: true });
        },
        setTyping: (event, typing) => {
          if (event.sender === notchWindow?.webContents) setTyping(typing === true);
        },
        inFront: () =>
          BrowserWindow.getAllWindows().some((win) => win !== notchWindow && win.isFocused()),
        openChat: (_event, sessionId) => {
          if (typeof sessionId !== "string" || sessionId.length === 0) return;
          openChat(sessionId);
        },
        ...decisions
      },
      trust
    );
  }

  return { current: () => notchWindow, registerIpc };
}

module.exports = { createNotchWindow };
