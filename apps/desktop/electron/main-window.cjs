const path = require("node:path");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { rendererUrl } = require("./renderer-protocol.ts");
const { watchWindowPresentation } = require("./window-presentation.cjs");
const { ipcContract: ipc } = require("./ipc-contract.cjs");

const RELOAD_INTERVAL_MS = 30_000;
/** @param {string} reason */
const reloadsAfterGone = (reason) => reason !== "clean-exit";
function createReloadThrottle() {
  let last = Number.NEGATIVE_INFINITY;
  return {
    reserve() {
      const at = Date.now();
      const next = Math.max(at, last + RELOAD_INTERVAL_MS);
      last = next;
      return next - at;
    }
  };
}

const TRAFFIC_LIGHT_INSET = { x: 18, y: 18 };
const TRAFFIC_LIGHT_SIZE = 14;
const APP_ICON_PATH = path.join(__dirname, "icons", "arden-icon-composer-1024.png");
const DARK_BACKGROUND = "#100f0f";
const LIGHT_BACKGROUND = "#ece9e0";
const GESTURE = Object.freeze({ scrollBegin: "gestureScrollBegin", scrollEnd: "gestureScrollEnd" });

/**
 * @param {{
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   nativeTheme: import("electron").NativeTheme,
 *   devServerUrl: string | undefined,
 *   windowBounds: ReturnType<typeof import("./window-bounds.cjs").createWindowBounds>,
 *   interfaceZoom: ReturnType<typeof import("./interface-zoom.cjs").createInterfaceZoom>,
 *   desktopRecords: import("./desktop-records.ts").DesktopRecords,
 *   browser: import("./browser-ipc.ts").DesktopBrowser,
 *   contextMenus: import("./context-menu.ts").ContextMenuHost,
 *   links: ReturnType<typeof import("./links-ipc.cjs").createLinkRouter>,
 *   userTerminals: ReturnType<typeof import("./user-terminal.cjs").createUserTerminalRegistry<import("electron").WebContents>>,
 *   trust: ReturnType<typeof import("./main-trust.cjs").createRendererTrust>,
 *   isLifecycleOpen: () => boolean,
 *   closeWindow: (input: { event: import("electron").Event, window: import("electron").BrowserWindow }) => void,
 *   onClosed: () => void,
 * }} deps
 */
function createMainWindow({
  BrowserWindow,
  nativeTheme,
  devServerUrl,
  windowBounds,
  interfaceZoom,
  desktopRecords,
  browser,
  contextMenus,
  links,
  userTerminals,
  trust,
  isLifecycleOpen,
  closeWindow,
  onClosed
}) {
  /** @type {import("electron").BrowserWindow | null} */
  let mainWindow = null;
  const pageReloads = createReloadThrottle();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let pendingReload;

  /** @param {string} cause */
  function reload(cause) {
    const contents = mainWindow?.webContents;
    if (!contents || contents.isDestroyed() || !isLifecycleOpen()) return;
    if (pendingReload !== undefined) return;
    const delayMs = pageReloads.reserve();
    void desktopRecords.write({ event: "renderer_reload", surface: "main", cause, delayMs });
    if (delayMs === 0) {
      contents.reload();
      return;
    }
    pendingReload = setTimeout(() => {
      pendingReload = undefined;
      if (!contents.isDestroyed() && contents.isCrashed() && isLifecycleOpen()) contents.reload();
    }, delayMs);
  }

  /** @param {{ show: boolean }} options */
  function create({ show }) {
    const window = new BrowserWindow({
      show: false,
      ...windowBounds.initial(),
      title: "Arden",
      icon: APP_ICON_PATH,
      backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_BACKGROUND : LIGHT_BACKGROUND,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: TRAFFIC_LIGHT_INSET,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        additionalArguments: ardenWindowArguments("ardenDesktop"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        zoomFactor: interfaceZoom.factor()
      }
    });
    desktopRecords.markWindow(window);
    mainWindow = window;
    windowBounds.attach(window);
    interfaceZoom.attach(window.webContents);
    desktopRecords.watch(window.webContents, "main");
    browser.attachWindow(window);
    watchWindowPresentation(window, browser.setPresented);
    contextMenus.install(window.webContents);
    const contents = window.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      void links.open(url);
      return { action: "deny" };
    });
    contents.on("input-event", (_event, input) => {
      if (input.type === GESTURE.scrollBegin)
        contents.send(ipc.window.onTrackpadScrollBegin.channel);
      else if (input.type === GESTURE.scrollEnd)
        contents.send(ipc.window.onTrackpadScrollEnd.channel);
    });
    contents.on("will-navigate", (event, url) => {
      if (!trust.isTrustedRendererUrl(url)) event.preventDefault();
    });
    contents.on("will-frame-navigate", (event) => {
      if (
        !event.isMainFrame &&
        !event.url.startsWith("about:") &&
        !trust.isVisualizationFrameUrl(event.url)
      ) {
        event.preventDefault();
      }
    });
    contents.on("did-navigate", () => {
      browser.manager()?.view.hidePlacements();
    });
    contents.on("render-process-gone", (_event, details) => {
      browser.manager()?.view.hidePlacements();
      if (reloadsAfterGone(details.reason)) reload(details.reason);
    });
    contents.on("destroyed", () => {
      userTerminals.closeOwner(contents);
    });
    window.on("close", (event) => {
      closeWindow({ event, window });
    });
    window.on("closed", () => {
      browser.manager()?.view.hidePlacements();
      browser.attachWindow(null);
      userTerminals.closeOwner(contents);
      mainWindow = null;
      onClosed();
    });
    window.on("enter-full-screen", () => {
      mainWindow?.webContents.send(ipc.window.onFullScreenChange.channel, true);
    });
    window.on("leave-full-screen", () => {
      mainWindow?.webContents.send(ipc.window.onFullScreenChange.channel, false);
    });
    if (show) window.once("ready-to-show", () => mainWindow?.show());
    if (devServerUrl) window.loadURL(devServerUrl);
    else window.loadURL(rendererUrl("index.html"));
  }

  function show() {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      create({ show: true });
    }
    return mainWindow;
  }

  function revealIfHidden() {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) mainWindow.show();
    } else {
      create({ show: true });
    }
  }

  function sendReportProblem() {
    if (mainWindow && !mainWindow.isDestroyed())
      mainWindow.webContents.send(ipc.service.onReportProblem.channel);
  }

  function reportProblem() {
    const contents = mainWindow?.webContents;
    if (contents?.isLoading()) contents.once("did-finish-load", sendReportProblem);
    else sendReportProblem();
  }

  return {
    create,
    current: () => mainWindow,
    reload,
    reportProblem,
    revealIfHidden,
    show,
    trafficLights: { inset: TRAFFIC_LIGHT_INSET, size: TRAFFIC_LIGHT_SIZE }
  };
}

module.exports = { createMainWindow };
