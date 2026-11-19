const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");

const NOTE_WIDTH = 380;
const NOTE_HEIGHT = 380;
const NOTE_INSET = 4;

/** @param {{ x: number, y: number, width: number, height: number }} area */
function noteBounds(area) {
  return {
    x: Math.round(area.x + area.width - NOTE_WIDTH - NOTE_INSET),
    y: Math.round(area.y + NOTE_INSET),
    width: NOTE_WIDTH,
    height: NOTE_HEIGHT
  };
}

/**
 * @typedef {{ kind: "captured", captureId: string, image: { mediaType: "image/jpeg", data: string }, appName: string }
 *   | { kind: "permission-needed", access: import("./hand-capture.cjs").ScreenAccess }} NotePresentation
 */

/**
 * @param {{
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   globalShortcut: import("electron").GlobalShortcut,
 *   screen: import("electron").Screen,
 *   url: string,
 *   openChat: (sessionId: string) => void,
 *   guideScreenRecording: () => Promise<unknown>,
 * }} options
 */
function createHandNoteWindow({
  BrowserWindow,
  globalShortcut,
  screen,
  url,
  openChat,
  guideScreenRecording
}) {
  /** @type {import("electron").BrowserWindow | null} */
  let noteWindow = null;
  let escapeClaimed = false;

  function create() {
    if (noteWindow && !noteWindow.isDestroyed()) return noteWindow;
    const win = new BrowserWindow({
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      width: NOTE_WIDTH,
      height: NOTE_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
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
    noteWindow = win;
    // Over fullscreen apps and every Space, without dropping the Dock icon
    // (see quick-window.cjs for why skipTransformProcessType is load-bearing).
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("closed", () => {
      noteWindow = null;
    });
    void win.loadURL(url);
    return win;
  }

  const releaseEscape = () => {
    if (!escapeClaimed) return;
    globalShortcut.unregister("Escape");
    escapeClaimed = false;
  };

  /** @param {import("electron").BrowserWindow} win @param {NotePresentation} value */
  function show(win, value) {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    win.setBounds(noteBounds(display.workArea));
    if (value.kind === "captured") {
      // The note field takes keys; a panel becomes key without activating Arden.
      win.show();
      win.focus();
      win.webContents.focus();
      // AppKit consumes Esc before a panel's page sees it: claim it while the field is up.
      if (!escapeClaimed)
        escapeClaimed = globalShortcut.register("Escape", () => {
          if (noteWindow && !noteWindow.isDestroyed())
            noteWindow.webContents.send(ipc.handNote.onCancel.channel);
        });
    } else {
      win.showInactive();
    }
    win.webContents.send(ipc.handNote.onPresent.channel, value);
  }

  /** @param {NotePresentation} value */
  function present(value) {
    const win = create();
    if (win.webContents.isLoading())
      win.webContents.once("did-finish-load", () => show(win, value));
    else show(win, value);
  }

  function close() {
    releaseEscape();
    if (noteWindow && !noteWindow.isDestroyed() && noteWindow.isVisible()) noteWindow.hide();
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.handNote>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.handNote,
      {
        settle: () => {
          releaseEscape();
          if (noteWindow && !noteWindow.isDestroyed()) noteWindow.blur();
        },
        close: () => close(),
        openChat: (_event, sessionId) => {
          if (typeof sessionId !== "string" || sessionId.length === 0) return;
          openChat(sessionId);
        },
        openScreenRecording: async () => {
          await guideScreenRecording();
        }
      },
      trust
    );
  }

  return { present, close, current: () => noteWindow, registerIpc };
}

module.exports = { createHandNoteWindow };
