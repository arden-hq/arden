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
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  utilityProcess,
  powerSaveBlocker
} = require("electron");
const path = require("node:path");
const { errorMessage } = require("./unknown.cjs");
const { createMainProcessFetch } = require("./main-process-fetch.cjs");
const { createServerSupervisor, resolveDesktopDataRoot } = require("./server-supervisor.cjs");
const { createSystemPermissions } = require("./system-permissions.cjs");
const { resolvePermissionOwner } = require("./system-permission-targets.cjs");
const { isOwnerAvailable } = require("./system-permission-values.cjs");
const { APP_BUNDLE_ID } = require("./app-identity-values.cjs");
const { screenAccessOf } = require("./hand-capture.cjs");
const { installMicrophonePermission } = require("./app-media-permission.cjs");
const { nativeHelper } = require("./native-helpers.cjs");
const { createHandNoteWindow } = require("./hand-note-window.cjs");
const { createNotchWindow } = require("./notch-window.cjs");
const { createHaptic } = require("./haptic.cjs");
const {
  createNotificationAccess,
  createNotificationSettingsQuery
} = require("./notification-access.cjs");
const { createDesktopRecords, desktopLogPath, desktopLogsDir } = require("./desktop-records.cjs");
const { createStartupFailure } = require("./startup-failure.cjs");
const { offerMoveToApplications } = require("./move-to-applications.cjs");
const { createDockIcon, createDockMenu } = require("./dock-menu.cjs");
const { createGoMenu } = require("./go-menu.cjs");
const { createCodexAuth } = require("./codex-auth.cjs");
const { createCredentialVault } = require("./credential-vault.cjs");
const { createSiteSecrets } = require("./site-secrets.cjs");
const { createVaultHost } = require("./vault-host.cjs");
const { touchIdFor } = require("./vault-card-pay.cjs");
const { applyEphemeralProfile, onThrowawayProfile } = require("./ephemeral-profile.cjs");
const { createUserTerminalRegistry } = require("./user-terminal.cjs");
const { createWindowBounds } = require("./window-bounds.cjs");
const { createServiceLifecycle } = require("./service-lifecycle.cjs");
const { createAppLifecycle } = require("./app-lifecycle.cjs");
const { downloadUrl } = require("./release-channel.cjs");
const { buildCommit, buildLabel } = require("./build-label.cjs");
const { redactText, systemName } = require("./problem-report.cjs");
const { loadMcpOAuthApps, withMcpOAuthApps } = require("./mcp-oauth-client.cjs");
const { loadGoogleOAuthClient } = require("./google-oauth-client.cjs");
const { installDeveloperMenu } = require("./developer-menu.cjs");
const { createContextMenus } = require("./context-menu.cjs");
const { ipcContract: ipc } = require("./ipc-contract.cjs");
const { keepHiddenRenderersLive } = require("./renderer-frames.cjs");
const { createLocalService, serviceResources } = require("./local-service.cjs");
const { createDesktopBrowser } = require("./browser-ipc.cjs");
const { createLinkRouter } = require("./links-ipc.cjs");
const { DEFAULT_QUICK_SHORTCUT, createQuickWindow } = require("./quick-window.cjs");
const { createInterfaceZoom } = require("./interface-zoom.cjs");
const { publishCodexStatus } = require("./codex-ipc.cjs");
const {
  handleRendererScheme,
  migrateRendererStorage,
  registerRendererScheme,
  rendererUrl,
  RENDERER_ORIGIN
} = require("./renderer-protocol.cjs");
const { createRendererTrust, originOf } = require("./main-trust.cjs");
const { registerMainIpc } = require("./main-ipc.cjs");
const { createMainWindow } = require("./main-window.cjs");
const { createUpdateHost } = require("./main-updates.cjs");
const { createServiceTray } = require("./main-tray.cjs");
const { createHandCaptureHost } = require("./main-hand-capture.cjs");

const modulesLoadedMs = performance.now();
const mainProcessFetch = createMainProcessFetch(net);
const devServerUrl = process.env.ARDEN_DESKTOP_DEV_SERVER_URL;
const BACKGROUND_FLAG = "--background";
const SLOW_CREDENTIAL_MS = 250;
const startsInBackground = process.argv.includes(BACKGROUND_FLAG);
const isDev = Boolean(devServerUrl);
const build = buildLabel({
  version: app.getVersion(),
  packaged: app.isPackaged,
  commit: buildCommit({ packaged: app.isPackaged, appPath: app.getAppPath() })
});
const ephemeralUserData = applyEphemeralProfile(app, process.env);
const logsDir = desktopLogsDir(app, resolveDesktopDataRoot);
const desktopRecords = createDesktopRecords({ logsDir, app, version: build.label });
desktopRecords.markBoot("main_start", mainStartMs);
desktopRecords.markBoot("modules_loaded", modulesLoadedMs);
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
/** @typedef {import("./main-trust.cjs").IpcEvent} IpcEvent */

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
/** @type {ReturnType<typeof createHandCaptureHost> | null} */
let handCapture = null;
/** @type {ReturnType<typeof createVaultHost> | null} */
let vaultHost = null;

keepHiddenRenderersLive(app);
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
registerRendererScheme(protocol);

const getMainWindow = () => mainWindow.current();
const trust = createRendererTrust({ devServerUrl, getMainWindow });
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
  onLoginPath: (loginPath) => userTerminals.setPath(loginPath),
  onStateChange: () => serviceTray.refresh(),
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
/** @param {string} file */
const pageUrl = (file) => (isDev ? new URL(file, devServerUrl).toString() : rendererUrl(file));
/** @param {string} sessionId */
const openChat = (sessionId) => dockMenu.openChat(sessionId);
const quickCapture = createQuickWindow({
  BrowserWindow,
  globalShortcut,
  screen,
  url: pageUrl("quick-capture.html"),
  getMainWindow,
  contextMenus,
  openLink: links.open
});
const handNote = createHandNoteWindow({
  BrowserWindow,
  globalShortcut,
  screen,
  url: pageUrl("hand-note.html"),
  openChat,
  guideScreenRecording: async () => systemPermissions?.guide("screenRecording")
});
const haptic = createHaptic();
const notch = createNotchWindow({
  BrowserWindow,
  screen,
  url: pageUrl("notch.html"),
  openChat,
  getMainWindow
});
const mainWindow = createMainWindow({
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
  isLifecycleOpen: () => appLifecycle.isOpen(),
  closeWindow: (input) => appLifecycle.closeWindow(input),
  onClosed: () => {
    dockMenu.reset();
    goMenu.reset();
  }
});
const dockIcon = createDockIcon({ app, nativeTheme });
const dockMenu = createDockMenu({ dock: app.dock, Menu, showMainWindow: mainWindow.show });
const goMenu = createGoMenu({ Menu, MenuItem, showMainWindow: mainWindow.show });
const updates = createUpdateHost({
  app,
  Menu,
  MenuItem,
  Notification,
  getMainWindow,
  showMainWindow: mainWindow.show,
  activeRuns: localService.activeRuns,
  requestQuit: (options) => appLifecycle.requestQuit(options),
  refreshTray: () => serviceTray.refresh()
});
const serviceTray = createServiceTray({
  app,
  Menu,
  Tray,
  nativeImage,
  shell,
  localService,
  updates,
  mainWindow
});

app.on("second-instance", (_event, argv) => {
  if (!argv.includes(BACKGROUND_FLAG)) mainWindow.show();
});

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
    bundleName: isOwnerAvailable(owner) ? owner.name : undefined,
    choiceFile: path.join(app.getPath("userData"), "move-to-applications.json")
  });
  if (moved) return;
  handleRendererScheme({ protocol, net });
  dockIcon.start();
  if (ephemeralUserData) app.dock?.setBadge("temp");
  app.setAboutPanelOptions(build.about);
  const dataRootPath = resolveDesktopDataRoot(app.isPackaged, process.env, app.getPath("home"));
  const { registerFeedback } = require("./feedback.cjs");
  registerFeedback({
    ipcMain,
    app,
    buildLabel: build.label,
    isTrustedSender: trust.isTrustedSender,
    fetch: mainProcessFetch,
    isOnline: () => net.isOnline(),
    serviceLogPath: () => path.join(dataRootPath, "logs", "server.jsonl"),
    desktopLogPath: () => desktopLogPath(logsDir),
    capturePane: async () => (await browser.manager()?.view.capturePane()) ?? null
  });
  const { registerFavicons } = require("./favicons.cjs");
  registerFavicons({
    ipcMain,
    assertTrustedSender: trust.assertTrustedSender,
    fetch: mainProcessFetch,
    dataRootPath
  });
  installMicrophonePermission({
    session: session.defaultSession,
    getMainWindow,
    isAppDocument: trust.isTrustedRendererUrl
  });
  handCapture = createHandCaptureHost({ app, systemPreferences, globalShortcut, handNote });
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
    bundleId: app.isPackaged ? APP_BUNDLE_ID : undefined,
    restart: () => void appLifecycle.requestRestart(),
    isTrustedAppSender: (event) =>
      trust.isTrustedSender(event) &&
      (event.sender === getMainWindow()?.webContents ||
        event.sender === quickCapture.current()?.webContents)
  });
  codexAuth = createCodexAuth({
    safeStorage,
    userDataPath: app.getPath("userData"),
    fetch: mainProcessFetch,
    openExternal: (url) => shell.openExternal(url),
    onStatusChange: publishCodexStatus(getMainWindow),
    onCredentialTiming: (timing) => {
      if (timing.loadMs + (timing.refreshMs ?? 0) < SLOW_CREDENTIAL_MS) return;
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
    touchId: touchIdFor({
      systemPreferences,
      throwaway: onThrowawayProfile(app, ephemeralUserData),
      env: process.env
    }),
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
  registerMainIpc({
    ipcMain,
    trust: trust.ipcTrust,
    app,
    BrowserWindow,
    dialog,
    shell,
    clipboard,
    Notification,
    mainWindow,
    interfaceZoom,
    dataRootPath,
    buildLabel: build.label,
    userTerminals,
    localService,
    credentialVault,
    mcpOAuthApps,
    updates,
    codexAuth,
    browser,
    vault,
    links,
    contextMenus,
    quickCapture,
    handNote,
    notch,
    haptic,
    handCapture,
    dockMenu,
    goMenu,
    desktopRecords
  });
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
  mainWindow.create({ show: !startsInBackground });
  startupFailure.windowShown();
  desktopRecords.start();
  void browser.initialize();
  const diagnostics = installDeveloperMenu({
    getWindow: getMainWindow,
    assertTrustedSender: trust.assertTrustedSender
  });
  diagnostics.enableAgentAccess({ dataRoot: dataRootPath, buildLabel: build.label });
  serviceTray.create();
  dockMenu.reset();
  goMenu.reset();
  updates.start();
  updates.installMenu();
  quickCapture.warm();
  handCapture.start();
  if (!quickCapture.setShortcut(DEFAULT_QUICK_SHORTCUT)) {
    console.warn(
      `[arden] failed to register default global shortcut ${DEFAULT_QUICK_SHORTCUT} — already in use?`
    );
  }
  app.on("activate", mainWindow.revealIfHidden);
}

const appLifecycle = createAppLifecycle({
  stop: async (reason) => {
    systemPermissions?.dispose();
    await localService.stop(reason);
  },
  quit: () => {
    if (!updates.installOnQuit()) app.quit();
  },
  relaunch: () => {
    app.relaunch();
    app.quit();
  },
  onError: (error) => console.error(`[arden server] graceful stop failed: ${errorMessage(error)}`)
});
app.on("before-quit", (event) => appLifecycle.beforeQuit(event));
app.on("will-quit", () => {
  updates.dispose();
  desktopRecords.dispose();
  userTerminals.dispose();
  dockIcon.stop();
  codexAuth?.dispose();
  globalShortcut.unregisterAll();
  handCapture?.dispose();
  browser.dispose();
  vaultHost?.close();
  haptic.stop();
});
app.on("window-all-closed", () => undefined);
for (const signal of /** @type {const} */ (["SIGTERM", "SIGINT"])) {
  process.on(signal, () => {
    void appLifecycle.terminate({ graceMs: 10_000, exit: () => app.exit(0) });
  });
}
startupFailure.loaded();
