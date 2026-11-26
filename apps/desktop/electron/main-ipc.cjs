const path = require("node:path");
const { downloadUrl } = require("./release-channel.cjs");
const { systemName } = require("./problem-report.cjs");
const { readReleaseHistory } = require("./release-notes.cjs");
const { registerCodexIpc } = require("./codex-ipc.cjs");
const { registerGoogleIpc } = require("./google-ipc.cjs");
const { registerHostIpc } = require("./host-ipc.cjs");
const { registerMcpClientIpc } = require("./mcp-client-ipc.cjs");
const { registerTerminalIpc } = require("./terminal-ipc.cjs");
const { registerUpdateIpc } = require("./update-ipc.cjs");
const { createNotifications } = require("./notifications.cjs");
const { createSpeechToText } = require("./speech-to-text.cjs");
const { nativeHelper } = require("./native-helpers.cjs");

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   trust: ReturnType<typeof import("./main-trust.cjs").createRendererTrust>["ipcTrust"],
 *   app: import("electron").App,
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   dialog: import("electron").Dialog,
 *   shell: import("electron").Shell,
 *   clipboard: import("electron").Clipboard,
 *   Notification: typeof import("electron").Notification,
 *   mainWindow: ReturnType<typeof import("./main-window.cjs").createMainWindow>,
 *   interfaceZoom: ReturnType<typeof import("./interface-zoom.cjs").createInterfaceZoom>,
 *   dataRootPath: string,
 *   buildLabel: string,
 *   userTerminals: ReturnType<typeof import("./user-terminal.cjs").createUserTerminalRegistry<import("electron").WebContents>>,
 *   localService: ReturnType<typeof import("./local-service.cjs").createLocalService>,
 *   credentialVault: ReturnType<typeof import("./credential-vault.cjs").createCredentialVault>,
 *   mcpOAuthApps: Awaited<ReturnType<typeof import("./mcp-oauth-client.cjs").loadMcpOAuthApps>>,
 *   updates: ReturnType<typeof import("./main-updates.cjs").createUpdateHost>,
 *   codexAuth: ReturnType<typeof import("./codex-auth.cjs").createCodexAuth>,
 *   browser: ReturnType<typeof import("./browser-ipc.cjs").createDesktopBrowser>,
 *   vault: ReturnType<typeof import("./vault-host.cjs").createVaultHost>,
 *   links: ReturnType<typeof import("./links-ipc.cjs").createLinkRouter>,
 *   contextMenus: ReturnType<typeof import("./context-menu.cjs").createContextMenus>,
 *   quickCapture: ReturnType<typeof import("./quick-window.cjs").createQuickWindow>,
 *   handNote: ReturnType<typeof import("./hand-note-window.cjs").createHandNoteWindow>,
 *   notch: ReturnType<typeof import("./notch-window.cjs").createNotchWindow>,
 *   haptic: ReturnType<typeof import("./haptic.cjs").createHaptic>,
 *   handCapture: ReturnType<typeof import("./main-hand-capture.cjs").createHandCaptureHost>,
 *   dockMenu: ReturnType<typeof import("./dock-menu.cjs").createDockMenu>,
 *   goMenu: ReturnType<typeof import("./go-menu.cjs").createGoMenu>,
 *   desktopRecords: ReturnType<typeof import("./desktop-records.cjs").createDesktopRecords>,
 * }} deps
 */
function registerMainIpc(deps) {
  const {
    ipcMain,
    trust,
    app,
    BrowserWindow,
    dialog,
    shell,
    clipboard,
    Notification,
    mainWindow,
    interfaceZoom,
    dataRootPath,
    buildLabel,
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
  } = deps;

  registerHostIpc({
    ipcMain,
    trust,
    app,
    BrowserWindow,
    dialog,
    shell,
    clipboard,
    trafficLights: mainWindow.trafficLights,
    interfaceZoom,
    dataRoot: dataRootPath
  });
  registerTerminalIpc({
    ipcMain,
    trust,
    app,
    terminals: userTerminals,
    getWindow: mainWindow.current
  });
  localService.registerIpc(ipcMain, trust, {
    version: buildLabel,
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
  registerGoogleIpc({
    ipcMain,
    trust,
    BrowserWindow,
    dialog,
    request: localService.request
  });
  registerUpdateIpc({
    ipcMain,
    trust,
    controller: updates.controller,
    act: updates.act,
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
  notch.registerIpc(ipcMain, trust);
  haptic.registerIpc(ipcMain, trust);
  handCapture.registerIpc(ipcMain, trust);
  createSpeechToText({
    binary: nativeHelper("speech-to-text", { packaged: app.isPackaged })
  }).registerIpc(ipcMain, trust);
  createNotifications({ Notification, getMainWindow: mainWindow.current }).registerIpc(
    ipcMain,
    trust
  );
  dockMenu.registerIpc(ipcMain, trust);
  goMenu.registerIpc(ipcMain, trust);
  desktopRecords.registerIpc(ipcMain, trust);
}

module.exports = { registerMainIpc };
