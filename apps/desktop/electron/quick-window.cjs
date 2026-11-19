const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");

const DEFAULT_QUICK_SHORTCUT = "CommandOrControl+Shift+Space";

const QUICK_WIDTH = 656;
const QUICK_HEIGHT = 560;
const QUICK_VISIBLE_BOTTOM_GUTTER = 36;
const QUICK_BOTTOM_FRACTION = 0.15;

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
      // macOS: a non-activating NSPanel. The composer takes keyboard focus
      // WITHOUT activating arden — the user's current app stays active, its
      // menu bar stays up, and dismissal hands focus straight back. This is
      // what lets dismiss be a plain hide() instead of the old app.hide()
      // hack that vanished the main window along with the panel.
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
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
      // No vibrancy here — combining it with `transparent: true` produced
      // a visible dark frame around the card on macOS (the vibrancy layer
      // showed through wherever the renderer was transparent). We want
      // the card itself to be the entire visible surface.
      hasShadow: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: ardenWindowArguments("ardenDesktop"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // This window is created once at boot and lives HIDDEN between
        // summons. With Chromium's default throttling its renderer is
        // suspended while hidden — which silently stalls Vite's HMR socket,
        // so in dev the panel kept presenting the code it booted with no
        // matter what changed on disk. It also lets the summon paint from a
        // warm renderer instead of a throttled one.
        backgroundThrottling: false
      }
    });
    quickWindow = win;

    // Floats across all spaces / above fullscreen apps on macOS. Without
    // this the window is invisible if the user is in a fullscreen Chrome
    // tab when they hit the shortcut. skipTransformProcessType is load-
    // bearing: without it, visibleOnFullScreen flips the app's process
    // type to UIElementApplication — which REMOVES the arden icon from the
    // Dock. The panel window type already floats over fullscreen, so the
    // transformation is pure downside.
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    });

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
    // Non-activating panels become the key window without activating the
    // app, but Chromium doesn't route keyboard focus into the page on its
    // own in that state — without this, keystrokes reach the window and
    // die before the <input>.
    win.webContents.focus();
    // Esc NEVER reaches Chromium in a non-activating panel (AppKit consumes
    // it at the NSPanel layer — verified: before-input-event sees every key
    // EXCEPT Escape). Claim it as a global shortcut for exactly the lifetime
    // of the panel being visible; dismiss releases it.
    globalShortcut.register("Escape", () => {
      if (quickWindow && !quickWindow.isDestroyed()) {
        quickWindow.webContents.send(ipc.quickCapture.onDismiss.channel);
      }
    });
    win.webContents.send(ipc.quickCapture.onSummon.channel);
  }

  /** Hide the quick window. As a non-activating panel it never stole app
   *  activation, so macOS hands focus straight back to whatever app the
   *  user was in — no app.hide() (which would hide the main window too). */
  function dismiss() {
    globalShortcut.unregister("Escape");
    if (!quickWindow || quickWindow.isDestroyed() || !quickWindow.isVisible()) return;
    quickWindow.hide();
  }

  /**
   *  @param {string | null | undefined} accelerator */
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

module.exports = { DEFAULT_QUICK_SHORTCUT, createQuickWindow };
