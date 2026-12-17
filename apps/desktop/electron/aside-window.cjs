const path = require("node:path");
const { ipcContract: ipc } = require("./ipc-contract.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { watchWindowPresentation } = require("./window-presentation.cjs");

const FLOAT_OVER_FULLSCREEN_KEEPING_DOCK_ICON = {
  visibleOnFullScreen: true,
  skipTransformProcessType: true
};

const ASIDE_DEFAULT_WIDTH = 520;
const ASIDE_MIN_WIDTH = 400;
const ASIDE_MAX_WIDTH = 920;
const ASIDE_STAGE_PAD = 16;
const ASIDE_MIN_HEIGHT = 76;
const ASIDE_EXPANDED_MIN_HEIGHT = 180;
const ASIDE_AUTO_MAX_HEIGHT = 560;
const ASIDE_MAX_HEIGHT = 820;
const ASIDE_MARGIN_BOTTOM = 16;
const ASIDE_MARGIN_TOP = 8;
const ASIDE_EDGE_PAD = 12;

/** @typedef {"compact" | "collapsed" | "open"} AsideFit */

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

function createAsideSizing() {
  /** @type {AsideFit} */
  let fit = "compact";
  /** @type {number | null} */
  let manualHeight = null;
  return {
    isManual: () => manualHeight !== null,
    /** @param {number} height @returns {boolean} */
    userResized(height) {
      if (fit === "compact" || fit === "collapsed" || height <= ASIDE_MIN_HEIGHT + 24) return false;
      const wasManual = manualHeight !== null;
      manualHeight = height;
      return !wasManual;
    },
    /**
     * @param {{ height: number, fit: AsideFit }} input
     * @param {{ x: number, y: number, width: number, height: number }} bounds
     * @param {{ x: number, y: number, width: number, height: number }} area
     * @param {number} [zoom]
     */
    fit(input, bounds, area, zoom = 1) {
      fit = input.fit;
      const cleared = fit === "compact" && manualHeight !== null;
      if (cleared) manualHeight = null;
      const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
      const maxWorkH = Math.max(
        ASIDE_MIN_HEIGHT,
        area.height - ASIDE_MARGIN_TOP - ASIDE_MARGIN_BOTTOM
      );
      const minHeight =
        fit === "open" ? Math.min(ASIDE_EXPANDED_MIN_HEIGHT, maxWorkH) : ASIDE_MIN_HEIGHT;
      const scaledHeight = Math.ceil((input.height + ASIDE_STAGE_PAD * 2) * scale);
      const targetH = Math.round(
        fit === "open" && manualHeight !== null
          ? Math.max(minHeight, Math.min(maxWorkH, manualHeight))
          : Math.max(minHeight, Math.min(ASIDE_AUTO_MAX_HEIGHT, maxWorkH, scaledHeight))
      );
      if (bounds.height === targetH) return { cleared, minHeight, bounds: undefined };
      const centerY = bounds.y + bounds.height / 2;
      const areaMidY = area.y + area.height / 2;
      const nextY = centerY > areaMidY ? bounds.y + (bounds.height - targetH) : bounds.y;
      const minY = area.y + ASIDE_MARGIN_TOP;
      const maxY = Math.max(minY, area.y + area.height - targetH - ASIDE_MARGIN_BOTTOM);
      const y = Math.round(Math.max(minY, Math.min(maxY, nextY)));
      return {
        cleared,
        minHeight,
        bounds: { x: bounds.x, y, width: bounds.width, height: targetH }
      };
    }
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
  /** @type {{ payload: Record<string, unknown>, focus: boolean } | null} */
  let pendingPresentation = null;
  /** @type {Array<Record<string, unknown>>} */
  let pendingEvents = [];
  let loadAttached = false;
  let positioning = false;
  let contentProtection = true;
  let currentWidth = ASIDE_DEFAULT_WIDTH;
  let currentHeight = ASIDE_MIN_HEIGHT;
  let appliedHeight = ASIDE_MIN_HEIGHT;
  let currentMinHeight = ASIDE_MIN_HEIGHT;
  const sizing = createAsideSizing();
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
    positioning = true;
    currentMinHeight = minH;
    win.setMinimumSize(ASIDE_MIN_WIDTH, minH);
    const actual = win.getBounds();
    currentWidth = actual.width;
    currentHeight = actual.height;
    appliedHeight = actual.height;
    positioning = false;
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
    win.setContentProtection(contentProtection);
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
      if (heightChanged && sizing.userResized(bounds.height)) emitSized(win, true);
      const display = screen.getDisplayMatching(bounds);
      savedByDisplay.set(display.id, { x: bounds.x, y: bounds.y });
    });
    win.on("closed", () => {
      asideWindow = null;
      pendingPresentation = null;
      pendingEvents = [];
      loadAttached = false;
    });
    void win.loadURL(url);
    return win;
  }

  /** @param {{ height: number, fit: AsideFit }} input */
  function resize(input) {
    if (!asideWindow || asideWindow.isDestroyed() || !Number.isFinite(input.height)) return;
    const bounds = asideWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const zoom = asideWindow.webContents.getZoomFactor();
    const next = sizing.fit(input, bounds, display.workArea, zoom);
    if (next.cleared) emitSized(asideWindow, false);
    if (next.bounds === undefined) {
      syncMinHeight(asideWindow, next.minHeight);
      return;
    }
    if (next.minHeight < currentMinHeight) syncMinHeight(asideWindow, next.minHeight);
    applyBounds(asideWindow, next.bounds);
    if (next.minHeight > currentMinHeight) syncMinHeight(asideWindow, next.minHeight);
    savedByDisplay.set(display.id, { x: next.bounds.x, y: next.bounds.y });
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
    emitSized(win, sizing.isManual());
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
      pendingPresentation = { payload, focus };
      if (!loadAttached) {
        loadAttached = true;
        win.webContents.once("did-finish-load", () => {
          loadAttached = false;
          const next = pendingPresentation;
          const queued = pendingEvents;
          pendingPresentation = null;
          pendingEvents = [];
          if (win.isDestroyed() || next === null) return;
          deliver(win, next.payload, next.focus);
          for (const event of queued) {
            if (!win.isDestroyed()) win.webContents.send(ipc.aside.onEvent.channel, event);
          }
        });
      }
      return;
    }
    deliver(win, payload, focus);
  }

  /** @param {Record<string, unknown>} payload */
  function emit(payload) {
    if (!asideWindow || asideWindow.isDestroyed()) return;
    if (asideWindow.webContents.isLoading() && pendingPresentation !== null) {
      if (payload["kind"] === "screen-ready") {
        pendingEvents = pendingEvents.filter((item) => item["kind"] !== "screen-ready");
      }
      pendingEvents.push(payload);
      return;
    }
    if (asideWindow.isVisible()) {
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
    pendingPresentation = null;
    pendingEvents = [];
    if (asideWindow && !asideWindow.isDestroyed() && asideWindow.isVisible()) {
      asideWindow.hide();
      asideWindow.webContents.send(ipc.window.onPresentationChange.channel, false);
    }
  }

  /** @param {boolean} enabled */
  function setContentProtection(enabled) {
    contentProtection = enabled;
    if (asideWindow && !asideWindow.isDestroyed()) {
      asideWindow.setContentProtection(enabled);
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
    setContentProtection,
    hide,
    isVisible,
    isFocused,
    getWindowId,
    openChat: openMainChat,
    current: () => asideWindow
  };
}

module.exports = { createAsideWindow, createAsideSizing };
