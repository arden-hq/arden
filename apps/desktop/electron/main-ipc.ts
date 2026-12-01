import path from "node:path";
import type {
  App,
  BrowserWindow,
  Clipboard,
  Dialog,
  IpcMain,
  MessageBoxOptions,
  Notification,
  OpenDialogOptions,
  Shell,
  WebContents
} from "electron";
import type { DesktopBrowser } from "./browser-ipc.ts";
import { registerCodexIpc, type CodexAuth } from "./codex-auth.ts";
import type { ContextMenuHost } from "./context-menu.ts";
import { createCredentialVault } from "./credential-vault.cjs";
import type { DesktopRecords } from "./desktop-records.ts";
import { resolveDesktopRoot } from "./desktop-root.ts";
import { createDockMenu } from "./dock-menu.cjs";
import { createGoMenu } from "./go-menu.cjs";
import { importGoogleOAuthClient } from "./google-oauth-client.cjs";
import type { createAsideHost } from "./aside-host.cjs";
import { createHandCaptureHost } from "./hand-capture.cjs";
import { createHandNoteWindow } from "./hand-note-window.cjs";
import { createHaptic } from "./haptic.cjs";
import { registerHostIpc } from "./host-ipc.cjs";
import { createInterfaceZoom } from "./interface-zoom.cjs";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import { createLinkRouter } from "./links-ipc.cjs";
import type { LocalService } from "./local-service.ts";
import type { createRendererTrust } from "./main-trust.cjs";
import { registerUpdateIpc, type UpdateHost } from "./main-updates.ts";
import { createMainWindow } from "./main-window.cjs";
import { importMcpOAuthClient, type loadMcpOAuthApps } from "./mcp-oauth-client.cjs";
import { nativeHelper } from "./native-helpers.ts";
import { createNotchWindow } from "./notch-window.cjs";
import { systemName } from "./problem-report.cjs";
import { createQuickWindow } from "./quick-window.cjs";
import { downloadUrl } from "./release-channel.cjs";
import { readReleaseHistory } from "./release-notes.cjs";
import { createSpeechToText } from "./speech-to-text.cjs";
import { registerTerminalIpc } from "./terminal-ipc.cjs";
import { fieldOf } from "./unknown.cjs";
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
  asideHost: ReturnType<typeof createAsideHost>;
  dockMenu: ReturnType<typeof createDockMenu>;
  goMenu: ReturnType<typeof createGoMenu>;
  desktopRecords: DesktopRecords;
}

const SIGN_IN_APP_TITLE = { slack: "Slack", github: "GitHub" } as const;
const isSignInApp = (value: unknown): value is keyof typeof SIGN_IN_APP_TITLE =>
  typeof value === "string" && Object.hasOwn(SIGN_IN_APP_TITLE, value);

function parseNotification(value: unknown) {
  const id = fieldOf(value, "id");
  const title = fieldOf(value, "title");
  const body = fieldOf(value, "body");
  if (typeof id !== "string" || id.length === 0 || id.length > 300) return undefined;
  if (typeof title !== "string" || title.trim().length === 0) return undefined;
  const rawApproval = fieldOf(value, "approval");
  const session = fieldOf(rawApproval, "session_id");
  const run = fieldOf(rawApproval, "run_id");
  const tool = fieldOf(rawApproval, "tool_call_id");
  const approval =
    typeof session === "string" &&
    session.length > 0 &&
    typeof run === "string" &&
    run.length > 0 &&
    typeof tool === "string" &&
    tool.length > 0
      ? { session_id: session, run_id: run, tool_call_id: tool }
      : null;
  return {
    id,
    title: title.trim().slice(0, 120),
    body: typeof body === "string" ? body.trim().slice(0, 300) : "",
    approval
  };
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
    asideHost,
    dockMenu,
    goMenu,
    desktopRecords
  } = deps;

  const chooseJsonFile = async (
    owner: BrowserWindow | null,
    title: string,
    filterName: string
  ): Promise<string | undefined> => {
    const options: OpenDialogOptions = {
      title,
      properties: ["openFile"],
      filters: [{ name: filterName, extensions: ["json"] }]
    };
    const choice = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    return choice.canceled ? undefined : choice.filePaths[0];
  };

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

  defineHandlers(
    ipcMain,
    ipc.mcp,
    {
      clientState: async (_event, preset) => {
        if (!isSignInApp(preset)) throw new TypeError("Unsupported sign-in app");
        const { reference, bundled } = mcpOAuthApps[preset];
        const custom = await credentialVault.resolveClient(reference);
        let source = "custom";
        if (custom === null) source = bundled === null ? "missing" : "arden";
        return { source };
      },
      importClient: async (event, preset) => {
        if (!isSignInApp(preset)) throw new TypeError("Unsupported sign-in app");
        const { reference } = mcpOAuthApps[preset];
        const title = SIGN_IN_APP_TITLE[preset];
        const { MCP_SERVER_PRESET, mcpDecoders, mcpRoutes } =
          await import("@arden-hq/protocol/mcp");
        const owner = WindowClass.fromWebContents(event.sender);
        return importMcpOAuthClient({
          chooseFile: () =>
            chooseJsonFile(owner, `Import ${title} app credentials`, "App credentials"),
          retireConnection: async () => {
            const response = await localService.request({
              path: mcpRoutes.collection,
              method: "GET"
            });
            if (!response.ok) throw new Error("Connections could not be read");
            const servers = mcpDecoders
              .list(response.data)
              .servers.filter(
                (server) =>
                  server.preset.kind === MCP_SERVER_PRESET.preset && server.preset.id === preset
              );
            if (servers.length > 0) {
              const options: MessageBoxOptions = {
                type: "question",
                buttons: ["Cancel", "Replace app"],
                defaultId: 0,
                cancelId: 0,
                message: `Replace the ${title} app?`,
                detail: `Your current ${title} connection and tool approvals will be cleared. Sign in again after importing.`
              };
              const choice =
                owner && !owner.isDestroyed()
                  ? await dialog.showMessageBox(owner, options)
                  : await dialog.showMessageBox(options);
              if (choice.response !== 1) return false;
            }
            for (const server of servers) {
              const removed = await localService.request({
                path: mcpRoutes.server(server.name),
                method: "DELETE"
              });
              if (!removed.ok) throw new Error(`${title} connection could not be cleared`);
            }
            return true;
          },
          save: (client) => credentialVault.setClient(reference, client)
        });
      }
    },
    trust
  );

  defineHandlers(
    ipcMain,
    ipc.google,
    {
      importClient: async (event) => {
        const { GOOGLE_CLIENT_SECRET, googleDecoders, googleRoutes } =
          await import("@arden-hq/protocol/google");
        const owner = WindowClass.fromWebContents(event.sender);
        return importGoogleOAuthClient({
          chooseFile: () =>
            chooseJsonFile(owner, "Import Google client", "Google Desktop app client"),
          decodeClient: googleDecoders.clientFile,
          configure: async ({ clientId, clientSecret }) => {
            const response = await localService.request({
              path: googleRoutes.client,
              method: "POST",
              body: JSON.stringify({
                clientId,
                secret: { kind: GOOGLE_CLIENT_SECRET.confidential, clientSecret }
              })
            });
            if (!response.ok) throw new Error("Google client could not be saved");
            return googleDecoders.configured(response.data);
          }
        });
      }
    },
    trust
  );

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
  asideHost.registerIpc(ipcMain, trust);
  createSpeechToText({
    binary: nativeHelper("speech-to-text", { packaged: app.isPackaged })
  }).registerIpc(ipcMain, trust);

  const shownNotifications = new Set<Notification>();
  let warnedNotificationFailure = false;
  defineHandlers(
    ipcMain,
    ipc.notifications,
    {
      show: (_event, value) => {
        const notification = parseNotification(value);
        if (notification === undefined || !NotificationClass.isSupported()) return false;
        const native = new NotificationClass({
          title: notification.title,
          body: notification.body
        });
        shownNotifications.add(native);
        native.on("click", () => {
          const main = mainWindow.current();
          if (!main || main.isDestroyed()) return;
          if (main.isMinimized()) main.restore();
          main.show();
          main.focus();
          main.webContents.send(ipc.notifications.onOpen.channel, {
            id: notification.id,
            approval: notification.approval
          });
        });
        native.on("close", () => shownNotifications.delete(native));
        native.on("failed", (_event, error) => {
          shownNotifications.delete(native);
          if (warnedNotificationFailure) return;
          warnedNotificationFailure = true;
          console.warn(
            `[arden notifications] macOS refused a notification (${error}). An unsigned Electron cannot post them; see scripts/sign-dev-electron.cjs.`
          );
        });
        native.show();
        return true;
      }
    },
    trust
  );

  dockMenu.registerIpc(ipcMain, trust);
  goMenu.registerIpc(ipcMain, trust);
  desktopRecords.registerIpc(ipcMain, trust);
}
