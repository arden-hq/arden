const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");

const DEFAULT_QUICK_SHORTCUT = "CommandOrControl+Shift+Space";

const QUICK_WIDTH = 656;
const QUICK_HEIGHT = 560;
const QUICK_VISIBLE_BOTTOM_GUTTER = 36;
const QUICK_BOTTOM_FRACTION = 0.15;
const FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON = {
  visibleOnFullScreen: true,
  skipTransformProcessType: true
};

/**
 * @param {{ x: number, y: number, width: number, height: number }} workArea
 */
function quickWindowBounds(workArea) {
  const { x: dx, y: dy, width: dw, height: dh } = workArea;
  const x = Math.round(dx + (dw - QUICK_WIDTH) / 2);
  const visibleBottom = dy + Math.round(dh * (1 - QUICK_BOTTOM_FRACTION));
  const y = Math.max(dy, visibleBottom - (QUICK_HEIGHT - QUICK_VISIBLE_BOTTOM_GUTTER));
  return { x, y, width: QUICK_WIDTH, height: QUICK_HEIGHT };
}

/**
 * @param {{
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   globalShortcut: import("electron").GlobalShortcut,
 *   screen: import("electron").Screen,
 *   url: string,
 *   getMainWindow: () => import("electron").BrowserWindow | null,
 *   contextMenus: { install(contents: import("electron").WebContents): void },
 *   openLink: (url: string) => Promise<unknown>,
 * }} options
 */
function createQuickWindow({
  BrowserWindow,
  globalShortcut,
  screen,
  url,
  getMainWindow,
  contextMenus,
  openLink
}) {
  /** @type {import("electron").BrowserWindow | null} */
  let quickWindow = null;
  /** @type {string | null} */
  let registeredShortcut = null;
  let summonPending = false;

  function create() {
    if (quickWindow && !quickWindow.isDestroyed()) return quickWindow;

    const win = new BrowserWindow({
      type: "panel",
      width: QUICK_WIDTH,
      height: QUICK_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      fullscreenable: false,
      hasShadow: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: ardenWindowArguments("ardenDesktop"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    quickWindow = win;

    win.setVisibleOnAllWorkspaces(true, FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON);

    contextMenus.install(win.webContents);
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      void openLink(target);
      return { action: "deny" };
    });

    win.on("blur", () => {
      dismiss();
    });

    win.on("closed", () => {
      quickWindow = null;
    });

    void win.loadURL(url);
    return win;
  }

  function warm() {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const contents = mainWindow.webContents;
    contents.once("did-finish-load", () => {
      contents
        .executeJavaScript(
          "new Promise(resolve => requestIdleCallback(() => resolve(), { timeout: 10000 }))"
        )
        .then(() => {
          if (quickWindow && !quickWindow.isDestroyed()) return;
          const current = getMainWindow();
          if (!current || current.isDestroyed()) return;
          create();
        })
        .catch(() => {});
    });
  }

  function show() {
    const win = create();
    if (win.isVisible()) {
      dismiss();
      return;
    }
    if (win.webContents.isLoading()) {
      if (summonPending) return;
      summonPending = true;
      win.webContents.once("did-finish-load", () => {
        summonPending = false;
        present(win);
      });
      return;
    }
    present(win);
  }

  /** @param {import("electron").BrowserWindow} win */
  function present(win) {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    win.setBounds(quickWindowBounds(display.workArea));
    win.show();
    win.focus();
    win.webContents.focus();
    globalShortcut.register("Escape", () => {
      if (quickWindow && !quickWindow.isDestroyed()) {
        quickWindow.webContents.send(ipc.quickCapture.onDismiss.channel);
      }
    });
    win.webContents.send(ipc.quickCapture.onSummon.channel);
  }

  function dismiss() {
    globalShortcut.unregister("Escape");
    if (!quickWindow || quickWindow.isDestroyed() || !quickWindow.isVisible()) return;
    quickWindow.hide();
  }

  /** @param {string | null | undefined} accelerator */
  function setShortcut(accelerator) {
    const target = accelerator || "";
    if (registeredShortcut === (target || null)) return true;
    if (registeredShortcut) {
      globalShortcut.unregister(registeredShortcut);
      registeredShortcut = null;
    }
    if (!target) {
      console.log("[arden] quick-capture shortcut: disabled");
      return true;
    }
    try {
      const ok = globalShortcut.register(target, show);
      if (ok) {
        registeredShortcut = target;
        console.log(`[arden] quick-capture shortcut: bound ${target}`);
        return true;
      }
    } catch (error) {
      console.warn(`[arden] quick-capture shortcut: bind threw for ${target}:`, error);
      return false;
    }
    console.warn(
      `[arden] quick-capture shortcut: OS refused ${target} (another app already owns it?)`
    );
    return false;
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.quickCapture>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.quickCapture,
      {
        close: () => {
          dismiss();
        },
        setShortcut: (_event, accelerator) => {
          if (accelerator != null && typeof accelerator !== "string") return false;
          return setShortcut(accelerator);
        }
      },
      trust
    );
  }

  return {
    current: () => quickWindow,
    warm,
    setShortcut,
    registerIpc
  };
}

module.exports = {
  DEFAULT_QUICK_SHORTCUT,
  FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON,
  createQuickWindow
};
