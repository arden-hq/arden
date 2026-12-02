const path = require("node:path");
const { ipcContract: ipc } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON } = require("./quick-window.cjs");
const { watchWindowPresentation } = require("./window-presentation.cjs");

const ASIDE_DEFAULT_WIDTH = 520;
const ASIDE_MIN_WIDTH = 400;
const ASIDE_MAX_WIDTH = 920;
const ASIDE_STAGE_PAD = 16;
const ASIDE_MIN_HEIGHT = 76;
const ASIDE_EXPANDED_MIN_HEIGHT = 180;
const ASIDE_AUTO_MAX_HEIGHT = 560;
const ASIDE_MAX_HEIGHT = 820;
const ASIDE_COMPACT_CONTENT_MAX = 72;
const ASIDE_MARGIN_BOTTOM = 16;
const ASIDE_MARGIN_TOP = 8;
const ASIDE_EDGE_PAD = 12;

/**
 * @param {{ x: number, y: number, width: number, height: number }} area
 * @param {number} width
 * @param {number} height
 */
function defaultAsideBounds(area, width = ASIDE_DEFAULT_WIDTH, height = ASIDE_MIN_HEIGHT) {
  const clampedW = Math.min(width, Math.max(ASIDE_MIN_WIDTH, area.width - ASIDE_EDGE_PAD * 2));
  const clampedH = Math.min(
    height,
    Math.max(ASIDE_MIN_HEIGHT, area.height - ASIDE_MARGIN_TOP - ASIDE_MARGIN_BOTTOM)
  );
  const minY = area.y + ASIDE_MARGIN_TOP;
  const maxY = Math.max(minY, area.y + area.height - clampedH - ASIDE_MARGIN_BOTTOM);
  return {
    x: Math.round(area.x + (area.width - clampedW) / 2),
    y: Math.round(maxY),
    width: clampedW,
    height: clampedH
  };
}

/**
 * @param {{ x: number, y: number }} point
 * @param {{ x: number, y: number, width: number, height: number }} area
 * @param {number} width
 * @param {number} height
 */
function clampAsideBounds(point, area, width, height) {
  const clampedW = Math.min(width, Math.max(ASIDE_MIN_WIDTH, area.width - ASIDE_EDGE_PAD * 2));
  const clampedH = Math.min(
    height,
    Math.max(ASIDE_MIN_HEIGHT, area.height - ASIDE_MARGIN_TOP - ASIDE_MARGIN_BOTTOM)
  );
  const minX = area.x + ASIDE_EDGE_PAD;
  const maxX = Math.max(minX, area.x + area.width - clampedW - ASIDE_EDGE_PAD);
  const minY = area.y + ASIDE_MARGIN_TOP;
  const maxY = Math.max(minY, area.y + area.height - clampedH - ASIDE_MARGIN_BOTTOM);
  return {
    x: Math.round(Math.max(minX, Math.min(maxX, point.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, point.y))),
    width: clampedW,
    height: clampedH
  };
}

/**
 * @param {{
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   screen: import("electron").Screen,
 *   url: string,
 *   openChat: (sessionId: string) => void,
 *   openLink?: (target: string) => unknown,
 * }} options
 */
function createAsideWindow({ BrowserWindow, screen, url, openChat, openLink }) {
  /** @type {import("electron").BrowserWindow | null} */
  let asideWindow = null;
  let positioning = false;
  let currentWidth = ASIDE_DEFAULT_WIDTH;
  let currentHeight = ASIDE_MIN_HEIGHT;
  let appliedHeight = ASIDE_MIN_HEIGHT;
  let currentMinHeight = ASIDE_MIN_HEIGHT;
  /** @type {number | null} */
  let manualHeight = null;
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

  /** @param {import("electron").BrowserWindow} win @param {boolean} manual */
  const emitSized = (win, manual) => {
    if (!win.isDestroyed()) {
      win.webContents.send(ipc.aside.onEvent.channel, { kind: "sized", manual });
    }
  };

  /** @param {import("electron").BrowserWindow} win @param {{ x: number, y: number, width: number, height: number }} bounds */
  const applyBounds = (win, bounds) => {
    positioning = true;
    win.setBounds(bounds);
    const actual = win.getBounds();
    currentWidth = actual.width;
    currentHeight = actual.height;
    appliedHeight = actual.height;
    positioning = false;
  };

  /** @param {import("electron").BrowserWindow} win @param {number} minH */
  const syncMinHeight = (win, minH) => {
    if (minH === currentMinHeight) return;
    currentMinHeight = minH;
    win.setMinimumSize(ASIDE_MIN_WIDTH, minH);
  };

  function create() {
    if (asideWindow && !asideWindow.isDestroyed()) return asideWindow;
    currentMinHeight = ASIDE_MIN_HEIGHT;
    const win = new BrowserWindow({
      type: "panel",
      width: currentWidth,
      height: currentHeight,
      minWidth: ASIDE_MIN_WIDTH,
      maxWidth: ASIDE_MAX_WIDTH,
      minHeight: ASIDE_MIN_HEIGHT,
      maxHeight: ASIDE_MAX_HEIGHT,
      frame: false,
      transparent: true,
      resizable: true,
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
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (typeof openLink === "function") void openLink(target);
      return { action: "deny" };
    });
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
    win.on("resize", () => {
      if (positioning || win.isDestroyed()) return;
      const bounds = win.getBounds();
      currentWidth = Math.max(ASIDE_MIN_WIDTH, Math.min(ASIDE_MAX_WIDTH, bounds.width));
      const heightChanged = Math.abs(bounds.height - appliedHeight) >= 2;
      currentHeight = bounds.height;
      appliedHeight = bounds.height;
      if (heightChanged && bounds.height > ASIDE_MIN_HEIGHT + 24) {
        const wasManual = manualHeight !== null;
        manualHeight = bounds.height;
        if (!wasManual) emitSized(win, true);
      }
      const display = screen.getDisplayMatching(bounds);
      savedByDisplay.set(display.id, { x: bounds.x, y: bounds.y });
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
    const isCompact = contentHeight <= ASIDE_COMPACT_CONTENT_MAX;
    if (isCompact && manualHeight !== null) {
      manualHeight = null;
      emitSized(asideWindow, false);
    }
    const bounds = asideWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const area = display.workArea;
    const maxWorkH = Math.max(
      ASIDE_MIN_HEIGHT,
      area.height - ASIDE_MARGIN_TOP - ASIDE_MARGIN_BOTTOM
    );
    const minH = isCompact ? ASIDE_MIN_HEIGHT : Math.min(ASIDE_EXPANDED_MIN_HEIGHT, maxWorkH);
    syncMinHeight(asideWindow, minH);
    if (manualHeight !== null) return;
    const targetH = Math.round(
      Math.max(minH, Math.min(ASIDE_AUTO_MAX_HEIGHT, maxWorkH, contentHeight + ASIDE_STAGE_PAD * 2))
    );
    if (Math.abs(bounds.height - targetH) < 2) return;
    const centerY = bounds.y + bounds.height / 2;
    const areaMidY = area.y + area.height / 2;
    const nextY = centerY > areaMidY ? bounds.y + (bounds.height - targetH) : bounds.y;
    const minY = area.y + ASIDE_MARGIN_TOP;
    const maxY = Math.max(minY, area.y + area.height - targetH - ASIDE_MARGIN_BOTTOM);
    const clampedY = Math.round(Math.max(minY, Math.min(maxY, nextY)));
    applyBounds(asideWindow, { x: bounds.x, y: clampedY, width: bounds.width, height: targetH });
    savedByDisplay.set(display.id, { x: bounds.x, y: clampedY });
  }

  /** @param {import("electron").BrowserWindow} win @param {Record<string, unknown>} payload @param {boolean} focus */
  function deliver(win, payload, focus) {
    if (!win.isVisible()) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const saved = savedByDisplay.get(display.id);
      const bounds = saved
        ? clampAsideBounds(saved, display.workArea, currentWidth, currentHeight)
        : defaultAsideBounds(display.workArea, currentWidth, currentHeight);
      applyBounds(win, bounds);
    }
    emitEdge(win);
    emitSized(win, manualHeight !== null);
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

  function getWindowId() {
    if (!asideWindow || asideWindow.isDestroyed()) return undefined;
    try {
      const sourceId = asideWindow.getMediaSourceId();
      const match = /^window:(\d+):/.exec(sourceId);
      if (!match) return undefined;
      const parsed = Number.parseInt(match[1] ?? "", 10);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
    } catch {
      return undefined;
    }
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
    getWindowId,
    openChat: openMainChat,
    current: () => asideWindow
  };
}

module.exports = { createAsideWindow };
