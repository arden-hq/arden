const mainStartMs = performance.now();
import path from "node:path";
import {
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
  powerSaveBlocker,
  type Event,
  type WebContents
} from "electron";
import { createCodexAuth, publishCodexStatus, type CodexAuth } from "./codex-auth.ts";
import { resolveDesktopRoot } from "./desktop-root.ts";
import { createLocalService, serviceResources } from "./local-service.ts";
import { registerMainIpc } from "./main-ipc.ts";
import {
  handleRendererScheme,
  migrateRendererStorage,
  registerRendererScheme,
  rendererUrl,
  RENDERER_ORIGIN
} from "./renderer-protocol.ts";
import { createAppLifecycle } from "./app-lifecycle.cjs";
import { installMicrophonePermission } from "./app-media-permission.cjs";
import { createDesktopBrowser } from "./browser-ipc.ts";
import { buildCommit, buildLabel } from "./build-label.cjs";
import { createContextMenus } from "./context-menu.ts";
import { createCredentialVault } from "./credential-vault.cjs";
import { createDesktopRecords, desktopLogPath, desktopLogsDir } from "./desktop-records.ts";
import { installDeveloperMenu } from "./developer-menu.cjs";
import { createDockIcon, createDockMenu } from "./dock-menu.cjs";
import { applyEphemeralProfile, onThrowawayProfile } from "./ephemeral-profile.cjs";
import { registerFavicons } from "./favicons.cjs";
import { registerFeedback } from "./feedback.cjs";
import { createGoMenu } from "./go-menu.cjs";
import { loadGoogleOAuthClient } from "./google-oauth-client.cjs";
import { screenAccessOf } from "./hand-capture.cjs";
import { createHandNoteWindow } from "./hand-note-window.cjs";
import { createHaptic } from "./haptic.cjs";
import { createInterfaceZoom } from "./interface-zoom.cjs";
import { ipcContract as ipc } from "./ipc-contract.cjs";
import { createLinkRouter } from "./links-ipc.cjs";
import { createHandCaptureHost } from "./main-hand-capture.cjs";
import { createMainProcessFetch } from "./main-process-fetch.cjs";
import { createServiceTray } from "./main-tray.cjs";
import { createRendererTrust, originOf } from "./main-trust.cjs";
import { createUpdateHost } from "./main-updates.ts";
import { createMainWindow } from "./main-window.cjs";
import { loadMcpOAuthApps, withMcpOAuthApps } from "./mcp-oauth-client.cjs";
import { offerMoveToApplications } from "./move-to-applications.cjs";
import { createNotchWindow } from "./notch-window.cjs";
import {
  createNotificationAccess,
  createNotificationSettingsQuery
} from "./notification-access.cjs";
import { redactText, systemName } from "./problem-report.cjs";
import { DEFAULT_QUICK_SHORTCUT, createQuickWindow } from "./quick-window.cjs";
import { downloadUrl } from "./release-channel.cjs";
import { keepHiddenRenderersLive } from "./renderer-frames.cjs";
import { createServerSupervisor, resolveDesktopDataRoot } from "./server-supervisor.ts";
import { createServiceLifecycle } from "./service-lifecycle.cjs";
import { createSiteSecrets } from "./site-secrets.cjs";
import { createStartupFailure } from "./startup-failure.cjs";
import { resolvePermissionOwner } from "./system-permission-targets.cjs";
import { isOwnerAvailable } from "./system-permission-targets.cjs";
import { createSystemPermissions } from "./system-permissions.ts";
import { errorMessage } from "./unknown.cjs";
import { createUserTerminalRegistry, type TerminalEvent } from "./user-terminal.cjs";
import { touchIdFor } from "./vault-card-pay.cjs";
import { createVaultHost } from "./vault-host.cjs";
import { createWindowBounds } from "./window-bounds.cjs";

const modulesLoadedMs = performance.now();
const APP_BUNDLE_ID = "com.arden.desktop";
const DESKTOP_ROOT = resolveDesktopRoot(__dirname);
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

const userTerminals = createUserTerminalRegistry({
  send: (owner: WebContents, payload: TerminalEvent) => {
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

let codexAuth: CodexAuth | null = null;
let systemPermissions: ReturnType<typeof createSystemPermissions> | null = null;
let handCapture: ReturnType<typeof createHandCaptureHost> | null = null;
let vaultHost: ReturnType<typeof createVaultHost> | null = null;

keepHiddenRenderersLive(app);
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
registerRendererScheme(protocol);

const getMainWindow = () => mainWindow.current();
const trust = createRendererTrust({ devServerUrl, getMainWindow });
let keepAwakeBlocker: number | null = null;
const localService = createLocalService({
  createSupervisor: createServerSupervisor,
  utilityProcess,
  fetch: mainProcessFetch,
  version: app.getVersion(),
  rendererOrigin: isDev ? originOf(devServerUrl) : RENDERER_ORIGIN,
  resources: serviceResources({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: DESKTOP_ROOT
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
const pageUrl = (file: string): string =>
  isDev ? new URL(file, devServerUrl).toString() : rendererUrl(file);
const openChat = (sessionId: string): void => dockMenu.openChat(sessionId);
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

async function startApp(): Promise<void> {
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
    appRoot: DESKTOP_ROOT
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
    appRoot: DESKTOP_ROOT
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
  powerMonitor.on("shutdown", (event?: Event) => {
    event?.preventDefault();
    void appLifecycle.requestQuit();
  });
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
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void appLifecycle.terminate({ graceMs: 10_000, exit: () => app.exit(0) });
  });
}
startupFailure.loaded();
