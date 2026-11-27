import path from "node:path";
import type {
  App,
  BrowserWindow,
  Clipboard,
  Dialog,
  IpcMain,
  Notification,
  Shell,
  WebContents
} from "electron";
import { registerCodexIpc, type CodexAuth } from "./codex-auth.ts";
import { resolveDesktopRoot } from "./desktop-root.ts";
import type { LocalService } from "./local-service.ts";
import { nativeHelper } from "./native-helpers.ts";
import type { DesktopBrowser } from "./browser-ipc.ts";
import type { ContextMenuHost } from "./context-menu.ts";
import { createCredentialVault } from "./credential-vault.cjs";
import type { DesktopRecords } from "./desktop-records.ts";
import { createDockMenu } from "./dock-menu.cjs";
import { createGoMenu } from "./go-menu.cjs";
import { registerGoogleIpc } from "./google-ipc.cjs";
import { createHandNoteWindow } from "./hand-note-window.cjs";
import { createHaptic } from "./haptic.cjs";
import { registerHostIpc } from "./host-ipc.cjs";
import { createInterfaceZoom } from "./interface-zoom.cjs";
import { createLinkRouter } from "./links-ipc.cjs";
import { createHandCaptureHost } from "./main-hand-capture.cjs";
import type { createRendererTrust } from "./main-trust.cjs";
import type { UpdateHost } from "./main-updates.ts";
import { createMainWindow } from "./main-window.cjs";
import { registerMcpClientIpc } from "./mcp-client-ipc.cjs";
import type { loadMcpOAuthApps } from "./mcp-oauth-client.cjs";
import { createNotchWindow } from "./notch-window.cjs";
import { createNotifications } from "./notifications.cjs";
import { systemName } from "./problem-report.cjs";
import { createQuickWindow } from "./quick-window.cjs";
import { downloadUrl } from "./release-channel.cjs";
import { readReleaseHistory } from "./release-notes.cjs";
import { createSpeechToText } from "./speech-to-text.cjs";
import { registerTerminalIpc } from "./terminal-ipc.cjs";
import { registerUpdateIpc } from "./update-ipc.ts";
import type { createUserTerminalRegistry } from "./user-terminal.cjs";
import { createVaultHost } from "./vault-host.cjs";

export interface MainIpcDeps {
  ipcMain: IpcMain;
  trust: ReturnType<typeof createRendererTrust>["ipcTrust"];
  app: App;
  BrowserWindow: typeof BrowserWindow;
  dialog: Dialog;
  shell: Shell;
  clipboard: Clipboard;
  Notification: typeof Notification;
  mainWindow: ReturnType<typeof createMainWindow>;
  interfaceZoom: ReturnType<typeof createInterfaceZoom>;
  dataRootPath: string;
  buildLabel: string;
  userTerminals: ReturnType<typeof createUserTerminalRegistry<WebContents>>;
  localService: LocalService;
  credentialVault: ReturnType<typeof createCredentialVault>;
  mcpOAuthApps: Awaited<ReturnType<typeof loadMcpOAuthApps>>;
  updates: UpdateHost;
  codexAuth: CodexAuth;
  browser: DesktopBrowser;
  vault: ReturnType<typeof createVaultHost>;
  links: ReturnType<typeof createLinkRouter>;
  contextMenus: ContextMenuHost;
  quickCapture: ReturnType<typeof createQuickWindow>;
  handNote: ReturnType<typeof createHandNoteWindow>;
  notch: ReturnType<typeof createNotchWindow>;
  haptic: ReturnType<typeof createHaptic>;
  handCapture: ReturnType<typeof createHandCaptureHost>;
  dockMenu: ReturnType<typeof createDockMenu>;
  goMenu: ReturnType<typeof createGoMenu>;
  desktopRecords: DesktopRecords;
}

export function registerMainIpc(deps: MainIpcDeps): void {
  const {
    ipcMain,
    trust,
    app,
    BrowserWindow: WindowClass,
    dialog,
    shell,
    clipboard,
    Notification: NotificationClass,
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
    BrowserWindow: WindowClass,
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
    BrowserWindow: WindowClass,
    dialog,
    vault: credentialVault,
    apps: mcpOAuthApps,
    request: localService.request
  });
  registerGoogleIpc({
    ipcMain,
    trust,
    BrowserWindow: WindowClass,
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
          : path.join(resolveDesktopRoot(__dirname), "../../docs/releases"),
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
  createNotifications({
    Notification: NotificationClass,
    getMainWindow: mainWindow.current
  }).registerIpc(ipcMain, trust);
  dockMenu.registerIpc(ipcMain, trust);
  goMenu.registerIpc(ipcMain, trust);
  desktopRecords.registerIpc(ipcMain, trust);
}
