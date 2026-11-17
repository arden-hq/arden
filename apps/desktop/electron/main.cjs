const mainStartMs = performance.now();
const {
  app,
  BrowserWindow,
  Menu,
  MenuItem,
  Tray,
  WebContentsView,
  clipboard,
  crashReporter,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  utilityProcess
} = require("electron");
const { formatBytes } = require("./vendor/std.cjs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { errorMessage } = require("./unknown.cjs");
const { createMainProcessFetch } = require("./main-process-fetch.cjs");
const { createServerSupervisor, resolveDesktopDataRoot } = require("./server-supervisor.cjs");
const { createSystemPermissions, resolvePermissionOwner } = require("./system-permissions.cjs");
const { createHandCapture, screenAccessOf } = require("./hand-capture.cjs");
const { allowsAppMicrophone } = require("./app-media-permission.cjs");
const { createSpeechToText } = require("./speech-to-text.cjs");
const { createHandNoteWindow } = require("./hand-note-window.cjs");
const { createNotifications } = require("./notifications.cjs");
const {
  createNotificationAccess,
  createNotificationSettingsQuery
} = require("./notification-access.cjs");
const { createDesktopRecords, desktopLogPath, desktopLogsDir } = require("./desktop-records.cjs");
const { createReloadThrottle, reloadsAfterGone } = require("./main-page-recovery.cjs");
const { createStartupFailure } = require("./startup-failure.cjs");
const { offerMoveToApplications } = require("./move-to-applications.cjs");
const { createDockMenu } = require("./dock-menu.cjs");
const { createGoMenu } = require("./go-menu.cjs");
const { createCodexAuth } = require("./codex-auth.cjs");
const { createCredentialVault } = require("./credential-vault.cjs");
const { createSiteSecrets } = require("./site-secrets.cjs");
const { createVaultHost } = require("./vault-host.cjs");
const { touchIdFor } = require("./vault-card-pay.cjs");
const { createUserTerminalRegistry } = require("./user-terminal.cjs");
const { createWindowBounds } = require("./window-bounds.cjs");
const { createServiceLifecycle } = require("./service-lifecycle.cjs");
const { createAppLifecycle } = require("./app-lifecycle.cjs");
const { createAutoUpdater, localUpdateFeed } = require("./auto-updater.cjs");
const { downloadUrl, releaseChannel } = require("./release-channel.cjs");
const { readReleaseHistory } = require("./release-notes.cjs");
const { buildCommit, buildLabel } = require("./build-label.cjs");
const { redactText, systemName } = require("./problem-report.cjs");
const { serviceTrayItems } = require("./service-tray.cjs");
const { loadMcpOAuthApps, withMcpOAuthApps } = require("./mcp-oauth-client.cjs");
const { registerMcpClientIpc } = require("./mcp-client-ipc.cjs");
const { loadGoogleOAuthClient } = require("./google-oauth-client.cjs");
const { installDeveloperMenu } = require("./developer-menu.cjs");
const { createContextMenus } = require("./context-menu.cjs");
const { ipcContract: ipc, surfaceArgument } = require("./ipc-contract.cjs");
const { createLocalService, serviceResources } = require("./local-service.cjs");
const { createDesktopBrowser } = require("./browser-ipc.cjs");
const { createLinkRouter } = require("./links-ipc.cjs");
const { DEFAULT_QUICK_SHORTCUT, createQuickWindow } = require("./quick-window.cjs");
const { watchWindowPresentation } = require("./window-presentation.cjs");
const { registerHostIpc } = require("./host-ipc.cjs");
const { createInterfaceZoom } = require("./interface-zoom.cjs");
const { registerTerminalIpc } = require("./terminal-ipc.cjs");
const { createProcessMonitor } = require("./process-monitor.cjs");
const { registerGoogleIpc } = require("./google-ipc.cjs");
const { publishCodexStatus, registerCodexIpc } = require("./codex-ipc.cjs");
const { publishUpdateStatus, registerUpdateIpc, sendUpdateNotice } = require("./update-ipc.cjs");
const { installAppMenuUpdateItem, updateMenuItem, updateNoticeText } = require("./update-menu.cjs");
const {
  handleRendererScheme,
  migrateRendererStorage,
  registerRendererScheme,
  rendererPathOf,
  rendererUrl,
  RENDERER_ORIGIN
} = require("./renderer-protocol.cjs");
const modulesLoadedMs = performance.now();
const mainProcessFetch = createMainProcessFetch(net);

const devServerUrl = process.env.ARDEN_DESKTOP_DEV_SERVER_URL;
const isDev = Boolean(devServerUrl);
const build = buildLabel({
  version: app.getVersion(),
  packaged: app.isPackaged,
  commit: buildCommit({ packaged: app.isPackaged, appPath: app.getAppPath() })
});
// `bun run dev --ephemeral` (scripts/dev.mjs) hands a throwaway userData so a
// run inherits no sign-in, vault, cookies or localStorage. Dev only: a
// packaged app never moves its profile. Must run before the single-instance
// lock, which is scoped to userData.
const ephemeralUserData =
  !app.isPackaged && process.env.ARDEN_EPHEMERAL === "1"
    ? process.env.ARDEN_DESKTOP_USER_DATA
    : undefined;
if (ephemeralUserData) app.setPath("userData", ephemeralUserData);

const logsDir = desktopLogsDir(app, resolveDesktopDataRoot);
const desktopRecords = createDesktopRecords({ logsDir, app, version: build.label });
desktopRecords.markBoot("main_start", mainStartMs);
desktopRecords.markBoot("modules_loaded", modulesLoadedMs);
// A process that crashes leaves a minidump in the app's crashDumps folder
// (Crashpad, pruned by its own size and age limits). Local only: nothing is
// uploaded. A renderer crash otherwise leaves only an unsymbolicated macOS
// report, which cannot tell an out-of-memory from a failed check.
crashReporter.start({ uploadToServer: false });
const interfaceZoom = createInterfaceZoom(app);
const windowBounds = createWindowBounds({ app, screen });
const startupFailure = createStartupFailure({
  app,
  dialog,
  shell,
  write: desktopRecords.write,
  logFile: desktopLogPath(logsDir),
  downloadUrl: downloadUrl(app.getVersion()),
  version: build.label,
  system: systemName,
  home: app.getPath("home")
});
startupFailure.install();
const notificationAccess = createNotificationAccess({
  query: createNotificationSettingsQuery({ packaged: app.isPackaged })
});

const ICON_DIR = path.join(__dirname, "icons");
const APP_ICON_PATH = path.join(ICON_DIR, "arden-icon-composer-1024.png");
const DOCK_ICON_PATH = path.join(ICON_DIR, "arden-dock-1024.png");
const DARK_DOCK_ICON_PATH = path.join(ICON_DIR, "arden-dock-dark-1024.png");
const TRAY_ICON_PATH = path.join(ICON_DIR, "trayTemplate.png");

function updateDockIcon() {
  if (process.platform !== "darwin" || !app.dock) return;
  app.dock.setIcon(nativeTheme.shouldUseDarkColors ? DARK_DOCK_ICON_PATH : DOCK_ICON_PATH);
}

/** @typedef {import("electron").IpcMainInvokeEvent | import("electron").IpcMainEvent} IpcEvent */

const userTerminals = createUserTerminalRegistry({
  /** @param {import("electron").WebContents} owner @param {import("./user-terminal.cjs").TerminalEvent} payload */
  send: (owner, payload) => {
    if (!owner.isDestroyed()) owner.send(ipc.terminal.onEvent.channel, payload);
  }
});
const serviceLifecycle = createServiceLifecycle({
  redact: (detail) => redactText(detail, { home: app.getPath("home") }),
  publish: (state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed())
        window.webContents.send(ipc.service.onState.channel, state);
    }
  }
});
/** @type {ReturnType<typeof createCodexAuth> | null} */
let codexAuth = null;
/** @type {ReturnType<typeof createSystemPermissions> | null} */
let systemPermissions = null;
/** @type {ReturnType<typeof createHandCapture> | null} */
let handCapture = null;
/** @type {ReturnType<typeof createVaultHost> | null} */
let vaultHost = null;

/** @param {import("./hand-capture.cjs").HandCaptureResult} result */
function describeHandCapture(result) {
  switch (result.kind) {
    case "captured":
      return `captured: ${result.appName || "unknown app"}, ${formatBytes(Math.round((result.image.data.length * 3) / 4))}`;
    case "permission-needed":
      return `permission-needed: screen recording ${result.access}`;
    case "failed":
      return `failed: ${result.reason}`;
    case "no-window":
      return "no-window";
  }
}
/** @type {ReturnType<typeof createAutoUpdater> | null} */
let updateController = null;
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
registerRendererScheme(protocol);

/** @param {string | undefined} value */
function originOf(value) {
  if (value === undefined) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** @param {Pick<IpcEvent, "senderFrame">} event */
function isTrustedSender(event) {
  const frameUrl = event.senderFrame?.url ?? "";
  return isTrustedRendererUrl(frameUrl);
}

/** @param {string} frameUrl */
function isTrustedRendererUrl(frameUrl) {
  if (isDev) return originOf(frameUrl) === originOf(devServerUrl);
  const file = rendererPathOf(frameUrl);
  return file === "index.html" || file === "quick-capture.html" || file === "hand-note.html";
}

/** @param {string} url */
function isVisualizationFrameUrl(url) {
  if (isDev) {
    const devUrl = devServerUrl;
    return (
      originOf(url) === originOf(devUrl) && new URL(url).pathname === "/visualization-frame.html"
    );
  }
  return rendererPathOf(url) === "visualization-frame.html";
}

/** @param {IpcEvent} event */
function assertTrustedSender(event) {
  if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender");
}

/** @type {import("electron").BrowserWindow | null} */
let mainWindow = null;
const getMainWindow = () => mainWindow;
const mainPageReloads = createReloadThrottle();
/** @type {ReturnType<typeof setTimeout> | undefined} */
let pendingMainReload;

/** @param {string} cause */
function reloadMainPage(cause) {
  const contents = mainWindow?.webContents;
  if (!contents || contents.isDestroyed() || !appLifecycle.isOpen()) return;
  if (pendingMainReload !== undefined) return;
  const delayMs = mainPageReloads.reserve();
  void desktopRecords.write({ event: "renderer_reload", surface: "main", cause, delayMs });
  if (delayMs === 0) {
    contents.reload();
    return;
  }
  pendingMainReload = setTimeout(() => {
    pendingMainReload = undefined;
    if (!contents.isDestroyed() && contents.isCrashed() && appLifecycle.isOpen()) contents.reload();
  }, delayMs);
}
// Shared with design/shell-chrome.css (--chrome-light-*): the shell controls sit on the
// light cluster's centers. The lights are 14px tall; the title bar the chrome
// draws is 50px at zoom 1 (light center at 25), and scales with page zoom.
const TRAFFIC_LIGHT_INSET = { x: 18, y: 18 };
const TRAFFIC_LIGHT_SIZE = 14;
/** @type {import("electron").Tray | null} */
let tray = null;

/** @type {number | null} */
let keepAwakeBlocker = null;
const localService = createLocalService({
  createSupervisor: createServerSupervisor,
  utilityProcess,
  fetch: mainProcessFetch,
  version: app.getVersion(),
  rendererOrigin: isDev ? originOf(devServerUrl) : RENDERER_ORIGIN,
  resources: serviceResources({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: path.join(__dirname, "..")
  }),
  lifecycle: serviceLifecycle,
  onStartupPhase: desktopRecords.serverStartupPhase,
  onKeepAwake: (hold) => {
    if (hold && keepAwakeBlocker === null) {
      keepAwakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
    } else if (!hold && keepAwakeBlocker !== null) {
      powerSaveBlocker.stop(keepAwakeBlocker);
      keepAwakeBlocker = null;
    }
  },
  // Launched from the Dock, the app has launchd's bare PATH; the daemon asks
  // the login shell once and the terminal drawer starts shells with its PATH.
  onLoginPath: (loginPath) => userTerminals.setPath(loginPath),
  onStateChange: () => updateTrayMenu(),
  onProviderChange: () => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed())
        window.webContents.send(ipc.service.onProviderChange.channel);
    }
  }
});
const browser = createDesktopBrowser({
  app,
  session,
  WebContentsView,
  dialog,
  shell,
  getWindow: getMainWindow
});
const links = createLinkRouter({ shell, browser });
const contextMenus = createContextMenus({
  Menu,
  clipboard,
  openLink: links.open,
  browserAvailable: () => browser.ready() && Boolean(browser.manager())
});
const quickCapture = createQuickWindow({
  BrowserWindow,
  globalShortcut,
  screen,
  url: isDev
    ? new URL("quick-capture.html", devServerUrl).toString()
    : rendererUrl("quick-capture.html"),
  getMainWindow,
  contextMenus,
  openLink: links.open
});

const handNote = createHandNoteWindow({
  BrowserWindow,
  globalShortcut,
  screen,
  url: isDev ? new URL("hand-note.html", devServerUrl).toString() : rendererUrl("hand-note.html"),
  openChat: (sessionId) => dockMenu.openChat(sessionId),
  guideScreenRecording: async () => systemPermissions?.guide("screenRecording")
});

function showMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else {
    createWindow({ show: true });
  }
  return mainWindow;
}

const dockMenu = createDockMenu({ dock: app.dock, Menu, showMainWindow });
const goMenu = createGoMenu({ Menu, MenuItem, showMainWindow });

/** @param {import("./service-tray.cjs").TrayAction} action */
function runTrayAction(action) {
  showMainWindow();
  if (action === "retry") void localService.restart().catch(() => {});
  if (action === "download") void shell.openExternal(downloadUrl(app.getVersion()));
  if (action === "report") {
    const contents = mainWindow?.webContents;
    if (contents?.isLoading()) contents.once("did-finish-load", () => sendReportProblem());
    else sendReportProblem();
  }
}

function sendReportProblem() {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(ipc.service.onReportProblem.channel);
}

/** @type {import("./update-ipc.cjs").UpdateAskedFrom} */
let updateAskedFrom = "row";

/**
 * @param {import("./update-menu.cjs").UpdateMenuItem["action"]} action
 * @param {import("./update-ipc.cjs").UpdateAskedFrom} from
 */
async function runUpdateAction(action, from) {
  updateAskedFrom = from;
  if (action === "check") void updateController?.check({ manual: true });
  if (action === "follow") updateController?.follow();
  if (action === "install") await updateController?.installReady();
}

/** @param {import("./auto-updater.cjs").UpdateAnnouncement} announcement */
function announceUpdate(announcement) {
  if (updateAskedFrom === "notice") noticeUpdate(announcement);
}

const sendNoticeToWindow = sendUpdateNotice(getMainWindow);
/** Native notifications stay referenced until closed, or macOS may drop their click. */
const updateNotifications = new Set();

/** @param {import("./auto-updater.cjs").UpdateAnnouncement} notice */
function noticeUpdate(notice) {
  const text = updateNoticeText(notice);
  if (sendNoticeToWindow(text) || !Notification.isSupported()) return;
  const native = new Notification({ title: text.title, body: text.detail ?? "" });
  updateNotifications.add(native);
  native.on("click", showMainWindow);
  native.on("close", () => updateNotifications.delete(native));
  native.show();
}

let appMenuUpdateItem = { refresh: () => {} };

function updateTrayMenu() {
  if (!tray) return;
  const update = updateMenuItem(updateController?.getState());
  const updateItem = {
    label: update.label,
    enabled: update.enabled,
    ...(update.toolTip === undefined ? {} : { toolTip: update.toolTip }),
    click: () => void runUpdateAction(update.action, "notice")
  };
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Arden", click: showMainWindow },
      { type: "separator" },
      ...serviceTrayItems(localService.state()).map((item) =>
        item.enabled
          ? { label: item.label, click: () => runTrayAction(item.action) }
          : { label: item.label, enabled: false }
      ),
      updateItem,
      { type: "separator" },
      { label: "Quit Arden", click: () => app.quit() }
    ])
  );
}

function createTray() {
  const image =
    process.platform === "darwin"
      ? nativeImage.createFromPath(TRAY_ICON_PATH)
      : nativeImage.createFromPath(APP_ICON_PATH).resize({ height: 18 });
  image.setTemplateImage(process.platform === "darwin");
  tray = new Tray(image);
  tray.setToolTip("Arden");
  updateTrayMenu();
}

app.on("second-instance", () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ show: true });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

/** @param {{ show: boolean }} options */
function createWindow({ show }) {
  const window = new BrowserWindow({
    show: false,
    ...windowBounds.initial(),
    title: "Arden",
    icon: APP_ICON_PATH,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#100f0f" : "#ece9e0",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: TRAFFIC_LIGHT_INSET,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: [surfaceArgument("ardenDesktop")],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // arden streams agent activity the user watches from OTHER windows. With
      // the default (true), Chromium throttles/pauses rAF + timers when this
      // window is backgrounded or occluded, freezing the SSE-driven UI until
      // refocus. Keep the renderer live in the background — the whole point of
      // a personal agent dashboard is updates you don't have to babysit.
      backgroundThrottling: false,
      webviewTag: false,
      zoomFactor: interfaceZoom.factor()
    }
  });
  desktopRecords.markWindow(window);
  mainWindow = window;
  windowBounds.attach(window);
  interfaceZoom.attach(window.webContents);
  desktopRecords.watch(window.webContents, "main");
  browser.attachWindow(mainWindow);
  watchWindowPresentation(window, browser.setPresented);
  contextMenus.install(mainWindow.webContents);
  const terminalWebContents = mainWindow.webContents;

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void links.open(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault();
  });

  // Sandboxed visualization documents can always navigate THEMSELVES —
  // neither sandbox flags nor CSP block self-navigation, so visual HTML could
  // exfiltrate data via location.href and load a remote page into the
  // renderer. Pin every subframe to its srcdoc/about:blank document, with
  // one exception: the app's own visualization-frame.html shell.
  mainWindow.webContents.on("will-frame-navigate", (event) => {
    if (
      !event.isMainFrame &&
      !event.url.startsWith("about:") &&
      !isVisualizationFrameUrl(event.url)
    ) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on("did-navigate", () => {
    browser.manager()?.hidePlacements();
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    browser.manager()?.hidePlacements();
    if (reloadsAfterGone(details.reason)) reloadMainPage(details.reason);
  });
  mainWindow.webContents.on("destroyed", () => {
    userTerminals.closeOwner(terminalWebContents);
  });

  mainWindow.on("close", (event) => {
    appLifecycle.closeWindow({ event, window, platform: process.platform });
  });
  mainWindow.on("closed", () => {
    browser.manager()?.hidePlacements();
    browser.attachWindow(null);
    userTerminals.closeOwner(terminalWebContents);
    mainWindow = null;
    dockMenu.reset();
    goMenu.reset();
  });
  mainWindow.on("enter-full-screen", () => {
    mainWindow?.webContents.send(ipc.window.onFullScreenChange.channel, true);
  });
  mainWindow.on("leave-full-screen", () => {
    mainWindow?.webContents.send(ipc.window.onFullScreenChange.channel, false);
  });

  if (show) mainWindow.once("ready-to-show", () => mainWindow?.show());
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadURL(rendererUrl("index.html"));
  }
}

app
  .whenReady()
  .then(startApp)
  .catch((error) => startupFailure.fail(error, "ready"));

async function startApp() {
  if (!isPrimaryInstance) return;
  const owner = resolvePermissionOwner({ executable: process.execPath, packaged: app.isPackaged });
  const moved = await offerMoveToApplications({
    app,
    dialog,
    bundleName: owner.kind === "unavailable" ? undefined : owner.name,
    choiceFile: path.join(app.getPath("userData"), "move-to-applications.json")
  });
  if (moved) return;
  handleRendererScheme({ protocol, net });
  updateDockIcon();
  nativeTheme.on("updated", updateDockIcon);
  if (ephemeralUserData) app.dock?.setBadge("temp");
  app.setAboutPanelOptions(build.about);
  const dataRootPath = resolveDesktopDataRoot(app.isPackaged, process.env, app.getPath("home"));
  const { registerFeedback } = require("./feedback.cjs");
  registerFeedback({
    ipcMain,
    app,
    buildLabel: build.label,
    isTrustedSender,
    fetch: mainProcessFetch,
    isOnline: () => net.isOnline(),
    serviceLogPath: () => path.join(dataRootPath, "logs", "server.jsonl"),
    desktopLogPath: () => desktopLogPath(logsDir),
    capturePane: async () => (await browser.manager()?.capturePane()) ?? null
  });

  const { registerFavicons } = require("./favicons.cjs");
  registerFavicons({
    ipcMain,
    assertTrustedSender,
    fetch: mainProcessFetch,
    dataRootPath
  });

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      callback(
        allowsAppMicrophone({
          permission,
          mediaTypes: "mediaTypes" in details ? details.mediaTypes : undefined,
          requestingUrl: details.requestingUrl ?? "",
          fromMainWindow: webContents === mainWindow?.webContents,
          isAppDocument: isTrustedRendererUrl
        })
      );
    }
  );

  handCapture = createHandCapture({
    binary: app.isPackaged
      ? path.join(process.resourcesPath, "native/hand-capture")
      : path.join(__dirname, "../.cache/native/hand-capture"),
    systemPreferences,
    globalShortcut,
    onPressed: () => {
      void handCapture?.capture().then((result) => {
        console.info(`[arden hand-capture] ${describeHandCapture(result)}`);
        if (result.kind === "captured")
          handNote.present({
            kind: "captured",
            captureId: randomUUID(),
            image: result.image,
            appName: result.appName
          });
        else if (result.kind === "permission-needed")
          handNote.present({ kind: "permission-needed", access: result.access });
      });
    }
  });

  systemPermissions = createSystemPermissions({
    app,
    screenAccess: handCapture.screenAccess,
    requestScreenAccess: handCapture.requestScreenAccess,
    microphoneAccess: () => screenAccessOf(systemPreferences.getMediaAccessStatus("microphone")),
    requestMicrophoneAccess: () => systemPreferences.askForMediaAccess("microphone"),
    BrowserWindow,
    ipcMain,
    shell,
    screen,
    nativeImage,
    nativeTheme,
    answeredFile: path.join(app.getPath("userData"), "folder-permissions.json"),
    notificationAccess: notificationAccess.status,
    refreshNotificationAccess: notificationAccess.refresh,
    bundleId: app.isPackaged ? "com.arden.desktop" : undefined,
    restart: () => void appLifecycle.requestRestart(),
    isTrustedAppSender: (event) =>
      isTrustedSender(event) &&
      (event.sender === mainWindow?.webContents ||
        event.sender === quickCapture.current()?.webContents)
  });

  codexAuth = createCodexAuth({
    safeStorage,
    userDataPath: app.getPath("userData"),
    fetch: mainProcessFetch,
    openExternal: (url) => shell.openExternal(url),
    onStatusChange: publishCodexStatus(getMainWindow),
    // The record shows whether a slow fetch was the saved-token read or the
    // network refresh. The engine asks often, so only slow fetches are kept.
    onCredentialTiming: (timing) => {
      if (timing.loadMs + (timing.refreshMs ?? 0) < 250) return;
      void desktopRecords.write({ event: "codex_credential", ...timing });
    }
  });
  const credentialVault = createCredentialVault({
    safeStorage,
    userDataPath: app.getPath("userData")
  });
  const mcpOAuthApps = await loadMcpOAuthApps({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: path.join(__dirname, "..")
  });
  const siteSecrets = createSiteSecrets({ vault: credentialVault });
  browser.useSiteSecrets(siteSecrets);
  const vault = createVaultHost({
    vault: credentialVault,
    siteSecrets,
    tempDirectory: app.getPath("temp"),
    touchId: touchIdFor({ systemPreferences, isPackaged: app.isPackaged, env: process.env }),
    findTab: (sessionId, tabRef) => browser.findAgentTab(sessionId, tabRef)
  });
  browser.useCardPayments(vault.payments);
  vaultHost = vault;
  const googleOAuthClient = await loadGoogleOAuthClient({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: path.join(__dirname, "..")
  });
  localService.start({
    dataRootPath,
    codexAuth,
    credentialVault: vault.brokerVault(withMcpOAuthApps(credentialVault, mcpOAuthApps)),
    googleOAuthClient,
    browserBroker: (request) => browser.execute(request)
  });

  const trust = {
    app: assertTrustedSender,
    /** @param {IpcEvent} event */
    "main-window": (event) => {
      assertTrustedSender(event);
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        throw new Error("Terminal requires the main window");
      }
    }
  };
  registerHostIpc({
    ipcMain,
    trust,
    app,
    BrowserWindow,
    dialog,
    shell,
    clipboard,
    trafficLights: { inset: TRAFFIC_LIGHT_INSET, size: TRAFFIC_LIGHT_SIZE },
    interfaceZoom,
    dataRoot: dataRootPath
  });
  registerTerminalIpc({ ipcMain, trust, app, terminals: userTerminals, getWindow: getMainWindow });
  localService.registerIpc(ipcMain, trust, {
    processes: createProcessMonitor({
      app,
      request: localService.request,
      tabs: () => browser.manager()?.processes() ?? [],
      windows: () => BrowserWindow.getAllWindows(),
      quickWindow: quickCapture.current,
      capture: () => handCapture?.processId()
    }),
    version: build.label,
    system: systemName,
    openDownload: () => shell.openExternal(downloadUrl(app.getVersion()))
  });
  registerMcpClientIpc({
    ipcMain,
    trust,
    BrowserWindow,
    dialog,
    vault: credentialVault,
    apps: mcpOAuthApps,
    request: localService.request
  });
  registerGoogleIpc({ ipcMain, trust, BrowserWindow, dialog, request: localService.request });
  registerUpdateIpc({
    ipcMain,
    trust,
    controller: () => updateController,
    act: runUpdateAction,
    releaseHistory: () =>
      readReleaseHistory({
        dir: app.isPackaged
          ? path.join(process.resourcesPath, "release-notes")
          : path.join(__dirname, "../../../docs/releases"),
        upTo: app.getVersion()
      })
  });
  registerCodexIpc({
    ipcMain,
    trust,
    codexAuth,
    credentialChanged: localService.credentialChanged
  });
  browser.registerIpc(ipcMain, trust);
  vault.registerIpc(ipcMain, trust);
  links.registerIpc(ipcMain, trust);
  contextMenus.registerIpc(ipcMain, trust);
  quickCapture.registerIpc(ipcMain, trust);
  handNote.registerIpc(ipcMain, trust);
  handCapture?.registerIpc(ipcMain, trust);
  createSpeechToText({
    binary: app.isPackaged
      ? path.join(process.resourcesPath, "native/speech-to-text")
      : path.join(__dirname, "../.cache/native/speech-to-text")
  }).registerIpc(ipcMain, trust);
  createNotifications({ Notification, getMainWindow }).registerIpc(ipcMain, trust);
  dockMenu.registerIpc(ipcMain, trust);
  goMenu.registerIpc(ipcMain, trust);
  desktopRecords.registerIpc(ipcMain, trust);
  // Electron passes an Event its typings leave out; preventing it holds the shutdown.
  powerMonitor.on(
    "shutdown",
    /** @param {import("electron").Event} [event] */ (event) => {
      event?.preventDefault();
      void appLifecycle.requestQuit();
    }
  );
  powerMonitor.on("suspend", () => {
    serviceLifecycle.suspend(true);
    localService.systemSleep(true);
  });
  powerMonitor.on("resume", () => {
    serviceLifecycle.suspend(false);
    localService.systemSleep(false);
  });

  if (!isDev) {
    try {
      await migrateRendererStorage({ WebContentsView, userDataPath: app.getPath("userData") });
    } catch (error) {
      console.warn(`[arden] renderer storage migration failed: ${errorMessage(error)}`);
    }
  }
  browser.create();
  createWindow({ show: true });
  startupFailure.windowShown();
  desktopRecords.start();
  void browser.initialize();
  const diagnostics = installDeveloperMenu({ getWindow: getMainWindow, assertTrustedSender });
  diagnostics.enableAgentAccess({ dataRoot: dataRootPath, buildLabel: build.label });
  createTray();
  dockMenu.reset();
  goMenu.reset();
  if (
    app.isPackaged &&
    process.platform === "darwin" &&
    releaseChannel(app.getVersion()) !== undefined
  ) {
    const { autoUpdater } = require("electron-updater");
    const publishUpdate = publishUpdateStatus(getMainWindow);
    const feedUrl = localUpdateFeed({ env: process.env, packaged: app.isPackaged });
    if (feedUrl !== undefined) console.warn(`[arden updater] using local update feed ${feedUrl}`);
    updateController = createAutoUpdater({
      updater: autoUpdater,
      version: app.getVersion(),
      ...(feedUrl === undefined ? {} : { feedUrl }),
      quit: () => app.quit(),
      publish: (state) => {
        updateTrayMenu();
        appMenuUpdateItem.refresh();
        publishUpdate(state);
        if (state.kind === "error") {
          console.warn(`[arden updater] ${state.detail}`);
        }
      },
      announce: announceUpdate,
      activeRuns: localService.activeRuns,
      install: (complete) => appLifecycle.requestQuit({ complete, reason: "restart" })
    });
    updateController.start();
    app.on("browser-window-focus", () => updateController?.cameToFront());
    app.on("activate", () => updateController?.cameToFront());
    updateTrayMenu();
  }
  if (process.platform === "darwin")
    appMenuUpdateItem = installAppMenuUpdateItem({
      Menu,
      MenuItem,
      getItem: () => updateMenuItem(updateController?.getState()),
      act: (action) => void runUpdateAction(action, "notice")
    });
  quickCapture.warm();
  handCapture?.start();

  if (!quickCapture.setShortcut(DEFAULT_QUICK_SHORTCUT)) {
    console.warn(
      `[arden] failed to register default global shortcut ${DEFAULT_QUICK_SHORTCUT} — already in use?`
    );
  }

  app.on("activate", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) mainWindow.show();
    } else {
      createWindow({ show: true });
    }
  });
}

const appLifecycle = createAppLifecycle({
  stop: async (reason) => {
    systemPermissions?.dispose();
    await localService.stop(reason);
  },
  quit: () => {
    if (!updateController?.installOnQuit()) app.quit();
  },
  relaunch: () => {
    app.relaunch();
    app.quit();
  },
  onError: (error) => console.error(`[arden server] graceful stop failed: ${errorMessage(error)}`)
});

app.on("before-quit", (event) => appLifecycle.beforeQuit(event));

app.on("will-quit", () => {
  updateController?.dispose();
  desktopRecords.dispose();
  userTerminals.dispose();
  nativeTheme.off("updated", updateDockIcon);
  codexAuth?.dispose();
  globalShortcut.unregisterAll();
  handCapture?.dispose();
  browser.dispose();
  vaultHost?.close();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// In dev mode the parent script (scripts/dev.mjs) sends SIGTERM/SIGINT to
// kill the Electron child during reloads. Without an explicit handler, the
// process dies before Chromium flushes pending localStorage writes — so any
// settings the user just toggled are lost on the next launch. Routing the
// signal through `app.quit()` runs the proper shutdown sequence (graceful
// renderer teardown + storage flush) before exiting.
for (const signal of /** @type {const} */ (["SIGTERM", "SIGINT"])) {
  process.on(signal, () => {
    void appLifecycle.terminate({ graceMs: 10_000, exit: () => app.exit(0) });
  });
}

startupFailure.loaded();
