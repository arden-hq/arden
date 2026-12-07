const fs = require("node:fs");
const path = require("node:path");
const { parseJsonText } = require("./api-response.cjs");
const { ardenWindowArguments } = require("./renderer-frames.cjs");
const { rendererUrl } = require("./renderer-protocol.ts");
const { writeAtomicSync } = require("./vendor/std.cjs");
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

const TRAFFIC_LIGHT_INSET = { x: 18, y: 19 };
const ONBOARDING_TRAFFIC_LIGHT_INSET = { x: 16, y: 16 };
const TRAFFIC_LIGHT_SIZE = 14;
const ONBOARDING_SIZE = { width: 792, height: 536 };
const APP_ICON_PATH = path.join(__dirname, "icons", "arden-icon-composer-1024.png");
const DARK_BACKGROUND = "#0e0e10";
const LIGHT_BACKGROUND = "#f2f2f4";
const GESTURE = Object.freeze({ scrollBegin: "gestureScrollBegin", scrollEnd: "gestureScrollEnd" });

/**
 * @param {string} file
 * @param {boolean} fallback
 */
function readOnboardingMode(file, fallback) {
  try {
    const parsed = parseJsonText(fs.readFileSync(file, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const active = Reflect.get(parsed, "active");
      if (typeof active === "boolean") return active;
    }
  } catch {}
  return fallback;
}

/**
 * @typedef {{
 *   once: (event: "leave-full-screen", listener: () => void) => unknown,
 *   isDestroyed: () => boolean,
 *   isMaximized: () => boolean,
 *   isFullScreen: () => boolean,
 *   maximize: () => void,
 *   unmaximize: () => void,
 *   setFullScreen: (flag: boolean) => void,
 *   center: () => void,
 *   setMinimumSize: (width: number, height: number) => void,
 *   setResizable: (resizable: boolean) => void,
 *   setMaximizable: (maximizable: boolean) => void,
 *   setFullScreenable: (fullscreenable: boolean) => void,
 *   setSize: (width: number, height: number, animate?: boolean) => void,
 *   setBounds: (bounds: { x: number, y: number, width: number, height: number }, animate?: boolean) => void,
 *   setWindowButtonPosition: (position: { x: number, y: number } | null) => void,
 * }} OnboardingWindowTarget
 */

/**
 * @param {{
 *   userDataDir: string,
 *   windowBounds: ReturnType<typeof import("./window-bounds.cjs").createWindowBounds>
 * }} options
 */
function createOnboardingWindowMode({ userDataDir, windowBounds }) {
  const onboardingFile = path.join(userDataDir, "onboarding-mode.json");
  const looksFresh =
    !windowBounds.hasSaved() && !fs.existsSync(path.join(userDataDir, "Local Storage"));
  let active = readOnboardingMode(onboardingFile, looksFresh);
  windowBounds.setSuspended(active);

  /** @param {OnboardingWindowTarget} window */
  function applyCompactBounds(window) {
    if (!active || window.isDestroyed()) return;
    if (window.isMaximized()) window.unmaximize();
    window.setMinimumSize(ONBOARDING_SIZE.width, ONBOARDING_SIZE.height);
    window.setResizable(false);
    window.setMaximizable(false);
    window.setFullScreenable(false);
    window.setSize(ONBOARDING_SIZE.width, ONBOARDING_SIZE.height, true);
    window.center();
    window.setWindowButtonPosition(ONBOARDING_TRAFFIC_LIGHT_INSET);
  }

  return {
    isActive: () => active,

    initialWindowOptions() {
      if (active) {
        return {
          width: ONBOARDING_SIZE.width,
          height: ONBOARDING_SIZE.height,
          minWidth: ONBOARDING_SIZE.width,
          minHeight: ONBOARDING_SIZE.height,
          resizable: false,
          maximizable: false,
          fullscreenable: false,
          trafficLightPosition: ONBOARDING_TRAFFIC_LIGHT_INSET
        };
      }
      const { maximized: _maximized, ...bounds } = windowBounds.initial();
      return {
        ...bounds,
        resizable: true,
        maximizable: true,
        fullscreenable: true,
        trafficLightPosition: TRAFFIC_LIGHT_INSET
      };
    },

    trafficLights() {
      return {
        inset: active ? ONBOARDING_TRAFFIC_LIGHT_INSET : TRAFFIC_LIGHT_INSET,
        size: TRAFFIC_LIGHT_SIZE
      };
    },

    /**
     * @param {boolean} next
     * @param {OnboardingWindowTarget | null} window
     */
    set(next, window) {
      const changed = next !== active;
      active = next;
      windowBounds.setSuspended(next);
      try {
        writeAtomicSync(onboardingFile, JSON.stringify({ active: next }));
      } catch {}
      if (!changed || !window || window.isDestroyed()) return active;
      if (next) {
        if (window.isFullScreen()) {
          window.once("leave-full-screen", () => applyCompactBounds(window));
          window.setFullScreen(false);
        } else {
          applyCompactBounds(window);
        }
      } else {
        const target = windowBounds.initial();
        window.setResizable(true);
        window.setMaximizable(true);
        window.setFullScreenable(true);
        window.setMinimumSize(target.minWidth, target.minHeight);
        if (target.x !== undefined && target.y !== undefined) {
          window.setBounds(
            { x: target.x, y: target.y, width: target.width, height: target.height },
            true
          );
        } else {
          window.setSize(target.width, target.height, true);
          window.center();
        }
        if (target.maximized) window.maximize();
        window.setWindowButtonPosition(TRAFFIC_LIGHT_INSET);
      }
      return active;
    }
  };
}

/**
 * @param {{
 *   app: Pick<import("electron").App, "getPath">,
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
  app,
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
  const onboarding = createOnboardingWindowMode({
    userDataDir: app.getPath("userData"),
    windowBounds
  });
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
      ...onboarding.initialWindowOptions(),
      title: "Arden",
      icon: APP_ICON_PATH,
      backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_BACKGROUND : LIGHT_BACKGROUND,
      titleBarStyle: "hiddenInset",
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
    if (onboarding.isActive()) window.center();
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

  /** @param {boolean} active */
  function setOnboardingMode(active) {
    return onboarding.set(active, mainWindow);
  }

  return {
    create,
    current: () => mainWindow,
    reload,
    reportProblem,
    revealIfHidden,
    setOnboardingMode,
    show,
    trafficLights: () => onboarding.trafficLights()
  };
}

module.exports = { createMainWindow, createOnboardingWindowMode };
