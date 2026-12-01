const path = require("node:path");
const { ipcContract: ipc } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON } = require("./quick-window.cjs");
const { watchWindowPresentation } = require("./window-presentation.cjs");

const ASIDE_WIDTH = 440;
const ASIDE_STAGE_PAD = 16;
const ASIDE_MIN_HEIGHT = 76;
const ASIDE_MAX_HEIGHT = 460;
const ASIDE_MARGIN_BOTTOM = 16;
const ASIDE_MARGIN_TOP = 8;
const ASIDE_EDGE_PAD = 12;

/** @param {{ x: number, y: number, width: number, height: number }} area @param {number} height */
function defaultAsideBounds(area, height = ASIDE_MIN_HEIGHT) {
  return {
    x: Math.round(area.x + (area.width - ASIDE_WIDTH) / 2),
    y: Math.round(area.y + area.height - height - ASIDE_MARGIN_BOTTOM),
    width: ASIDE_WIDTH,
    height
  };
}

/**
 * @param {{ x: number, y: number }} point
 * @param {{ x: number, y: number, width: number, height: number }} area
 * @param {number} height
 */
function clampAsideBounds(point, area, height) {
  const minX = area.x + ASIDE_EDGE_PAD;
  const maxX = Math.max(minX, area.x + area.width - ASIDE_WIDTH - ASIDE_EDGE_PAD);
  const minY = area.y + ASIDE_MARGIN_TOP;
  const maxY = Math.max(minY, area.y + area.height - height - ASIDE_MARGIN_BOTTOM);
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, point.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, point.y))),
    width: ASIDE_WIDTH,
    height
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
function createAsideWindow({ BrowserWindow, screen, url, openChat }) {
  /** @type {import("electron").BrowserWindow | null} */
  let asideWindow = null;
  let positioning = false;
  let currentHeight = ASIDE_MIN_HEIGHT;
  /** @type {Map<number, { x: number, y: number }>} */
  const savedByDisplay = new Map();

  /** @param {import("electron").BrowserWindow} win */
  const emitEdge = (win) => {
    const bounds = win.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const centerY = bounds.y + bounds.height / 2;
    const areaMidY = display.workArea.y + display.workArea.height / 2;
    const edge = centerY < areaMidY ? "top" : "bottom";
    win.webContents.send(ipc.aside.onEvent.channel, { kind: "anchor", edge });
  };

  function create() {
    if (asideWindow && !asideWindow.isDestroyed()) return asideWindow;
    const win = new BrowserWindow({
      type: "panel",
      width: ASIDE_WIDTH,
      height: currentHeight,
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
    asideWindow = win;
    watchWindowPresentation(win, () => {});
    win.setContentProtection(true);
    win.setVisibleOnAllWorkspaces(true, FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("blur", () => {
      if (!win.isDestroyed() && win.isVisible()) {
        win.webContents.send(ipc.aside.onEvent.channel, { kind: "blur" });
      }
    });
    win.on("moved", () => {
      if (positioning || win.isDestroyed()) return;
      const bounds = win.getBounds();
      const display = screen.getDisplayMatching(bounds);
      savedByDisplay.set(display.id, { x: bounds.x, y: bounds.y });
      emitEdge(win);
    });
    win.on("closed", () => {
      asideWindow = null;
    });
    void win.loadURL(url);
    return win;
  }

  /** @param {number} contentHeight */
  function resize(contentHeight) {
    if (!asideWindow || asideWindow.isDestroyed() || !Number.isFinite(contentHeight)) return;
    const targetH = Math.round(
      Math.max(ASIDE_MIN_HEIGHT, Math.min(ASIDE_MAX_HEIGHT, contentHeight + ASIDE_STAGE_PAD * 2))
    );
    const bounds = asideWindow.getBounds();
    if (Math.abs(bounds.height - targetH) < 2) return;
    currentHeight = targetH;
    const display = screen.getDisplayMatching(bounds);
    const area = display.workArea;
    const centerY = bounds.y + bounds.height / 2;
    const areaMidY = area.y + area.height / 2;
    const nextY = centerY > areaMidY ? bounds.y + (bounds.height - targetH) : bounds.y;
    const clampedY = Math.round(Math.max(area.y, Math.min(area.y + area.height - targetH, nextY)));
    positioning = true;
    asideWindow.setBounds({ x: bounds.x, y: clampedY, width: bounds.width, height: targetH });
    positioning = false;
    savedByDisplay.set(display.id, { x: bounds.x, y: clampedY });
  }

  /** @param {import("electron").BrowserWindow} win @param {Record<string, unknown>} payload @param {boolean} focus */
  function deliver(win, payload, focus) {
    if (!win.isVisible()) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const saved = savedByDisplay.get(display.id);
      const bounds = saved
        ? clampAsideBounds(saved, display.workArea, currentHeight)
        : defaultAsideBounds(display.workArea, currentHeight);
      positioning = true;
      win.setBounds(bounds);
      positioning = false;
    }
    emitEdge(win);
    if (focus) {
      win.show();
      win.focus();
      win.webContents.focus();
    } else if (!win.isVisible()) {
      win.showInactive();
    }
    win.webContents.send(ipc.window.onPresentationChange.channel, true);
    win.webContents.send(ipc.aside.onEvent.channel, payload);
  }

  /** @param {Record<string, unknown>} payload @param {{ focus?: boolean }} [options] */
  function present(payload, options = {}) {
    const focus = options.focus === true;
    const win = create();
    if (win.webContents.isLoading()) {
      win.webContents.once("did-finish-load", () => {
        if (!win.isDestroyed()) deliver(win, payload, focus);
      });
    } else {
      deliver(win, payload, focus);
    }
  }

  /** @param {Record<string, unknown>} payload */
  function emit(payload) {
    if (asideWindow && !asideWindow.isDestroyed() && asideWindow.isVisible()) {
      asideWindow.webContents.send(ipc.aside.onEvent.channel, payload);
    }
  }

  function isVisible() {
    return !!asideWindow && !asideWindow.isDestroyed() && asideWindow.isVisible();
  }

  function isFocused() {
    return !!asideWindow && !asideWindow.isDestroyed() && asideWindow.isFocused();
  }

  function hide() {
    if (asideWindow && !asideWindow.isDestroyed() && asideWindow.isVisible()) {
      asideWindow.hide();
      asideWindow.webContents.send(ipc.window.onPresentationChange.channel, false);
    }
  }

  /** @param {string} sessionId */
  function openMainChat(sessionId) {
    hide();
    if (sessionId.length > 0) openChat(sessionId);
  }

  return {
    present,
    emit,
    resize,
    hide,
    isVisible,
    isFocused,
    openChat: openMainChat,
    current: () => asideWindow
  };
}

module.exports = { createAsideWindow };
