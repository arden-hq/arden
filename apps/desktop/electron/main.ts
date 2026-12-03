const mainStartMs = performance.now();
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  Menu,
  MenuItem,
  Tray,
  View,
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
import { createDesktopBrowser } from "./browser-ipc.ts";
import { createComputerCursorOverlay } from "./computer-cursor-overlay.ts";
import { createContextMenus } from "./context-menu.ts";
import { createCredentialVault } from "./credential-vault.cjs";
import {
  createDesktopRecords,
  desktopLogPath,
  desktopLogsDir,
  startupFailureRecord,
  type StartupPhase
} from "./desktop-records.ts";
import { installDeveloperMenu } from "./developer-menu.cjs";
import { createDockIcon, createDockMenu } from "./dock-menu.cjs";
import { applyEphemeralProfile, onThrowawayProfile } from "./ephemeral-profile.cjs";
import { registerFavicons } from "./favicons.cjs";
import { registerFeedback } from "./feedback.cjs";
import { createGoMenu } from "./go-menu.cjs";
import { createAsideHost } from "./aside-host.cjs";
import { createAsideWindow } from "./aside-window.cjs";
import { loadGoogleOAuthClient } from "./google-oauth-client.cjs";
import { createHandCaptureHost, screenAccessOf } from "./hand-capture.cjs";
import { createHandNoteWindow } from "./hand-note-window.cjs";
import { createHaptic } from "./haptic.cjs";
import { createInterfaceZoom } from "./interface-zoom.cjs";
import { ipcContract as ipc } from "./ipc-contract.cjs";
import { createLinkRouter } from "./links-ipc.cjs";
import { createServiceTray } from "./main-tray.cjs";
import { createRendererTrust, originOf } from "./main-trust.cjs";
import { createUpdateHost } from "./main-updates.ts";
import { createMainWindow } from "./main-window.cjs";
import { loadMcpOAuthApps, withMcpOAuthApps } from "./mcp-oauth-client.cjs";
import {
  createNotificationAccess,
  createNotificationSettingsQuery
} from "./notification-access.cjs";
import { redactText, systemName } from "./problem-report.cjs";
import { DEFAULT_QUICK_SHORTCUT, createQuickWindow } from "./quick-window.cjs";
import { downloadUrl, releaseChannel } from "./release-channel.cjs";
import { keepHiddenRenderersLive } from "./renderer-frames.cjs";
import { createServerSupervisor, resolveDesktopDataRoot } from "./server-supervisor.ts";
import { createServiceLifecycle } from "./service-lifecycle.cjs";
import { createSiteSecrets } from "./site-secrets.cjs";
import { resolvePermissionOwner } from "./system-permission-targets.cjs";
import { isOwnerAvailable } from "./system-permission-targets.cjs";
import { createSystemPermissions } from "./system-permissions.ts";
import { isMissingFile } from "./errno-values.cjs";
import { errorMessage, fieldOf, parseJsonText } from "./unknown.cjs";
import { createUserTerminalRegistry, type TerminalEvent } from "./user-terminal.cjs";
import { touchIdFor } from "./vault-card-pay.cjs";
import { createVaultHost } from "./vault-host.cjs";
import { createWindowBounds } from "./window-bounds.cjs";

const modulesLoadedMs = performance.now();
const APP_BUNDLE_ID = "com.arden.desktop";
const DESKTOP_ROOT = resolveDesktopRoot(__dirname);
const mainProcessFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  net.fetch(input instanceof URL ? input.href : input, init);
const devServerUrl = process.env.ARDEN_DESKTOP_DEV_SERVER_URL;
const BACKGROUND_FLAG = "--background";
const SLOW_CREDENTIAL_MS = 250;
const startsInBackground = process.argv.includes(BACKGROUND_FLAG);
const isDev = Boolean(devServerUrl);
const build = (() => {
  const version = app.getVersion();
  const packaged = app.isPackaged;
  let commit: string | undefined;
  if (packaged) {
    try {
      const pkg = parseJsonText(
        fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8")
      );
      const stamp = fieldOf(pkg, "ardenCommit");
      commit = typeof stamp === "string" ? stamp : undefined;
    } catch {
      commit = undefined;
    }
  } else {
    try {
      commit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: app.getAppPath(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2_000
      }).trim();
    } catch {
      commit = undefined;
    }
  }
  const value = commit?.trim().toLowerCase() ?? "";
  const short = /^[0-9a-f]{7,40}$/.test(value) ? value.slice(0, 7) : undefined;
  if (!packaged) {
    const label = `${version}-dev+${short ?? "unknown"}`;
    return { label, about: { applicationVersion: label, version: "" } };
  }
  return short === undefined
    ? { label: version, about: { applicationVersion: version, version: "" } }
    : { label: `${version} (${short})`, about: { applicationVersion: version, version: short } };
})();
const ephemeralUserData = applyEphemeralProfile(app, process.env);
const logsDir = desktopLogsDir(app, resolveDesktopDataRoot);
const desktopRecords = createDesktopRecords({ logsDir, app, version: build.label });
desktopRecords.markBoot("main_start", mainStartMs);
desktopRecords.markBoot("modules_loaded", modulesLoadedMs);
crashReporter.start({ uploadToServer: false });
const interfaceZoom = createInterfaceZoom(app);
const windowBounds = createWindowBounds({ app, screen });
const startupFailure = (() => {
  const actions = ["retry", "logs", "download", "quit"] as const;
  const labels = {
    retry: "Try Again",
    logs: "Open Logs",
    download: "Download Latest",
    quit: "Quit"
  };
  const logFile = desktopLogPath(logsDir);
  const dlUrl = downloadUrl(app.getVersion());
  let windowShown = false;
  let loaded = false;
  let asking = false;
  async function recordFailure(error: unknown, phase: StartupPhase) {
    const record = startupFailureRecord({
      error,
      phase,
      version: build.label,
      system: systemName(),
      home: app.getPath("home")
    });
    console.error(`[arden] startup failed (${phase}): ${record.name}: ${record.message}`);
    await desktopRecords.write(record).catch(() => undefined);
    return record;
  }
  async function fail(error: unknown, phase: StartupPhase) {
    const record = await recordFailure(error, phase);
    if (windowShown || asking) return;
    asking = true;
    await app.whenReady();
    for (;;) {
      const { response } = await dialog.showMessageBox({
        type: "error",
        message: "Arden couldn’t start.",
        detail: `${record.name}: ${record.message}`.slice(0, 300),
        buttons: actions.map((a) => labels[a]),
        defaultId: 0,
        cancelId: 3,
        noLink: true
      });
      if (windowShown) return;
      const action = actions[response] ?? "quit";
      if (action === "logs") {
        shell.showItemInFolder(logFile);
        continue;
      }
      if (action === "retry") app.relaunch();
      if (action === "download") await shell.openExternal(dlUrl).catch(() => undefined);
      app.exit(action === "retry" ? 0 : 1);
      return;
    }
  }
  const uncaught = (error: unknown) =>
    void (loaded ? recordFailure(error, "uncaught") : fail(error, "uncaught"));
  return {
    fail,
    install: () => process.on("uncaughtException", uncaught),
    loaded: () => {
      loaded = true;
    },
    windowShown: () => {
      windowShown = true;
      process.off("uncaughtException", uncaught);
    }
  };
})();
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
let asideHost: ReturnType<typeof createAsideHost> | null = null;
let vaultHost: ReturnType<typeof createVaultHost> | null = null;

keepHiddenRenderersLive(app);
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
registerRendererScheme(protocol);

const getMainWindow = () => mainWindow.current();
const trust = createRendererTrust({ devServerUrl, getMainWindow });
let keepAwakeBlocker: number | null = null;
const computerCursor = createComputerCursorOverlay({ BrowserWindow, screen });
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
  onComputerCursor: (signal) => computerCursor.handle(signal),
  onStateChange: () => serviceTray.refresh(),
  onProviderChange: () => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed())
        window.webContents.send(ipc.service.onProviderChange.channel);
    }
  }
});
const blockedLoopbackPorts = (): ReadonlySet<number> => {
  const ports = new Set<number>();
  const servicePort = localService.port();
  if (servicePort !== null) ports.add(servicePort);
  const proxyPort = vaultHost?.proxyPort() ?? null;
  if (proxyPort !== null) ports.add(proxyPort);
  if (devServerUrl) {
    try {
      const parsed = new URL(devServerUrl);
      const devPort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      if (Number.isInteger(devPort) && devPort > 0) ports.add(devPort);
    } catch {}
  }
  return ports;
};

const browser = createDesktopBrowser({
  app,
  session,
  View,
  WebContentsView,
  dialog,
  shell,
  clipboard,
  blockedLoopbackPorts,
  onCursorTheme: (theme) => computerCursor.setTheme(theme),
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
const asideWindow = createAsideWindow({
  BrowserWindow,
  screen,
  url: pageUrl("aside.html"),
  openChat,
  openLink: links.open
});
const mainWindow = createMainWindow({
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
  isLifecycleOpen: () => appLifecycle.isOpen(),
  closeWindow: (input) => appLifecycle.closeWindow(input),
  onClosed: () => {
    dockMenu.reset();
    goMenu.reset();
  }
});
const dockIcon = createDockIcon({ app, nativeTheme });
const dockMenu = createDockMenu({
  dock: app.dock,
  Menu,
  showMainWindow: mainWindow.show,
  preserveBadge: Boolean(ephemeralUserData),
  onChatsChange: (chats) => serviceTray.setWork(chats)
});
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
  nativeTheme,
  shell,
  localService,
  updates,
  mainWindow,
  openChat
});

app.on("second-instance", (_event, argv) => {
  if (!argv.includes(BACKGROUND_FLAG)) mainWindow.show();
});

app
  .whenReady()
  .then(startApp)
  .catch((error) => startupFailure.fail(error, "ready"));

async function offerMoveToApplications(opts: {
  bundleName: string | undefined;
  choiceFile: string;
}): Promise<boolean> {
  if (opts.bundleName === undefined) return false;
  let declined = false;
  try {
    declined =
      fieldOf(parseJsonText(fs.readFileSync(opts.choiceFile, "utf8")), "declined") === true;
  } catch {}
  const releaseKey = (v: string): number[] | undefined => {
    if (releaseChannel(v) === undefined) return undefined;
    const [core = "", beta] = v.split("-beta.");
    return [...core.split(".").map(Number), beta === undefined ? Infinity : Number(beta)];
  };
  let installed: string | "unreadable" | undefined;
  try {
    const plist = fs.readFileSync(
      path.join("/Applications", opts.bundleName, "Contents", "Info.plist"),
      "utf8"
    );
    const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    installed = match?.[1] ?? "unreadable";
  } catch (err) {
    installed = isMissingFile(err) ? undefined : "unreadable";
  }
  const current = app.isPackaged ? releaseKey(app.getVersion()) : undefined;
  if (current === undefined || app.isInApplicationsFolder() || declined) return false;
  if (installed !== undefined) {
    const existing = installed === "unreadable" ? undefined : releaseKey(installed);
    if (existing === undefined) return false;
    for (let i = 0; i < Math.max(existing.length, current.length); i += 1) {
      const a = existing[i] ?? 0;
      const b = current[i] ?? 0;
      if (a !== b) {
        if (a > b) return false;
        break;
      }
      if (i === Math.max(existing.length, current.length) - 1) return false;
    }
  }
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "Move Arden to your Applications folder?",
    detail: "From there, Arden keeps itself up to date.",
    buttons: ["Move to Applications", "Not Now"],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  if (response !== 0) {
    try {
      fs.writeFileSync(opts.choiceFile, JSON.stringify({ declined: true }));
    } catch {}
    return false;
  }
  try {
    return app.moveToApplicationsFolder();
  } catch (error) {
    console.warn(`[arden] moving to Applications failed: ${String(error)}`);
    return false;
  }
}

async function startApp(): Promise<void> {
  if (!isPrimaryInstance) return;
  const owner = resolvePermissionOwner({ executable: process.execPath, packaged: app.isPackaged });
  const moved = await offerMoveToApplications({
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
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
      callback(
        permission === "media" &&
          webContents === getMainWindow()?.webContents &&
          mediaTypes !== undefined &&
          mediaTypes.length > 0 &&
          mediaTypes.every((type) => type === "audio") &&
          trust.isTrustedRendererUrl(details.requestingUrl ?? "")
      );
    }
  );
  handCapture = createHandCaptureHost({ app, systemPreferences, globalShortcut, handNote });
  asideHost = createAsideHost({
    app,
    systemPreferences,
    localService,
    asideWindow,
    tray: serviceTray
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
    haptic,
    handCapture,
    asideHost,
    dockMenu,
    goMenu,
    desktopRecords
  });
  powerMonitor.on("shutdown", (event?: Event) => {
    event?.preventDefault();
    void appLifecycle.requestQuit();
  });
  powerMonitor.on("suspend", () => {
    asideHost?.stopListenOnSleep();
    serviceLifecycle.suspend(true);
    localService.systemSleep(true);
  });
  powerMonitor.on("lock-screen", () => {
    asideHost?.stopListenOnSleep();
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
  asideHost.start();
  if (!quickCapture.setShortcut(DEFAULT_QUICK_SHORTCUT)) {
    console.warn(
      `[arden] failed to register default global shortcut ${DEFAULT_QUICK_SHORTCUT} — already in use?`
    );
  }
  app.on("activate", mainWindow.revealIfHidden);
}

let lifecyclePhase: "open" | "stopping" | "allowed" = "open";
let quitPending: Promise<void> | null = null;
const appLifecycle = {
  isOpen: () => lifecyclePhase === "open",
  requestQuit({
    complete = () => {
      if (!updates.installOnQuit()) app.quit();
    },
    reason = "quit"
  }: { complete?: () => void; reason?: "quit" | "restart" } = {}): Promise<void> {
    if (lifecyclePhase === "allowed") return Promise.resolve();
    if (quitPending) return quitPending;
    lifecyclePhase = "stopping";
    quitPending = (async () => {
      try {
        systemPermissions?.dispose();
        computerCursor.dispose();
        await localService.stop(reason);
      } catch (error) {
        console.error(`[arden server] graceful stop failed: ${errorMessage(error)}`);
      }
      lifecyclePhase = "allowed";
      complete();
    })().finally(() => {
      quitPending = null;
    });
    return quitPending;
  },
  requestRestart() {
    return appLifecycle.requestQuit({
      complete: () => {
        const args = process.argv.slice(1).filter((arg) => arg !== BACKGROUND_FLAG);
        app.relaunch({ args });
        app.quit();
      },
      reason: "restart"
    });
  },
  terminate({ graceMs, exit }: { graceMs: number; exit: () => void }) {
    setTimeout(exit, graceMs).unref();
    return appLifecycle.requestQuit();
  },
  beforeQuit(event: Event) {
    if (lifecyclePhase === "allowed") return;
    event.preventDefault();
    void appLifecycle.requestQuit();
  },
  closeWindow({ event, window }: { event: Event; window: BrowserWindow }) {
    if (lifecyclePhase !== "open") return;
    event.preventDefault();
    window.hide();
  }
};
app.on("before-quit", (event) => appLifecycle.beforeQuit(event));
app.on("will-quit", () => {
  updates.dispose();
  desktopRecords.dispose();
  userTerminals.dispose();
  dockIcon.stop();
  serviceTray.stop();
  codexAuth?.dispose();
  globalShortcut.unregisterAll();
  handCapture?.dispose();
  asideHost?.dispose();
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
