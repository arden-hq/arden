import path from "node:path";
import type {
  App,
  BrowserWindow,
  Clipboard,
  Dialog,
  IpcMain,
  Notification,
  Shell,
  View,
  WebContents,
  WebContentsView,
  session as SessionNamespace
} from "electron";
import { agentManager } from "./browser-card-gate.cjs";
import { DirectCdpAdapter } from "./browser-cdp-adapter.ts";
import { createCursorOverlay } from "./browser-cursor-overlay.ts";
import { BrowserManager, type BrowserState } from "./browser-manager.ts";
import { createPasskeyChooser, enablePasskeys } from "./browser-passkeys.cjs";
import { createSiteGrants, withPermissionRequests } from "./browser-permissions.ts";
import type { AgentPointer, BrowserTab } from "./browser-tab.cjs";
import { createBrowserTargetReader } from "./browser-target.cjs";
import { createBrowserToolHost, type BrowserCardPayments } from "./browser-tool-host.cjs";
import { createBrowserViews } from "./browser-views.cjs";
import { driveCursorCaptureFor } from "./drive-cursor-capture.cjs";
import { coalesceOncePerFrame } from "./event-batch.cjs";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import type { BrowserBrokerRequest } from "./server-supervisor-config.ts";
import type { createSiteSecrets } from "./site-secrets.cjs";
import { errorMessage } from "./unknown.cjs";
import type { AppChord } from "./vendor/shared.cjs";
import { BLANK_PAGE } from "./browser-url-policy.cjs";

const HIDDEN_STATE = {
  visible: false,
  bounds: { x: 0, y: 0, width: 0, height: 0 },
  active_session_ref: null,
  tabs: [],
  available: false
};

export interface DesktopBrowser {
  readonly manager: () => BrowserManager | null;
  readonly attachWindow: (window: BrowserWindow | null) => void;
  readonly setPresented: (next: boolean) => void;
  readonly ready: () => boolean;
  readonly create: () => void;
  readonly initialize: () => Promise<void>;
  readonly useSiteSecrets: (secrets: ReturnType<typeof createSiteSecrets>) => void;
  readonly useCardPayments: (payments: BrowserCardPayments) => void;
  readonly findAgentTab: (
    sessionId: string,
    tabRef: string
  ) => { tab: BrowserTab; guest: WebContents; origin: string } | undefined;
  readonly execute: (request: BrowserBrokerRequest) => Promise<unknown>;
  readonly registerIpc: (ipcMain: IpcMain, trust: TrustPolicies<typeof ipc.browser>) => void;
  readonly dispose: () => void;
}

export function createDesktopBrowser({
  app,
  session,
  View: BaseViewClass,
  WebContentsView: ViewClass,
  dialog,
  shell,
  clipboard,
  blockedLoopbackPorts,
  onCursorTheme,
  getWindow
}: {
  app: App;
  session: typeof SessionNamespace;
  View?: typeof View;
  WebContentsView: typeof WebContentsView;
  dialog: Pick<Dialog, "showMessageBox">;
  shell: Pick<Shell, "openExternal">;
  clipboard?: Clipboard;
  blockedLoopbackPorts?: () => ReadonlySet<number>;
  onCursorTheme?: (theme: unknown) => void;
  getWindow: () => BrowserWindow | null;
}): DesktopBrowser {
  const views = createBrowserViews({ View: BaseViewClass, WebContentsView: ViewClass });
  const cursor = createCursorOverlay({
    WebContentsView: ViewClass,
    views,
    onUserInput: (tabRef) => takeControl(tabRef),
    driveCapture: driveCursorCaptureFor(app, process.env)
  });
  let manager: BrowserManager | null = null;
  let adapter: DirectCdpAdapter | null = null;
  let toolHost: ReturnType<typeof createBrowserToolHost> | null = null;
  let siteSecrets: ReturnType<typeof createSiteSecrets> | null = null;
  let cardPayments: BrowserCardPayments | null = null;
  let ready = false;
  let presented = false;

  function liveContents(): WebContents | null {
    const window = getWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null;
    return window.webContents;
  }

  const pointerBatch = coalesceOncePerFrame({
    send: (updates: Array<{ tab_ref: string; pointer: AgentPointer }>) => {
      const contents = liveContents();
      if (!contents) return;
      const latest = new Map(updates.map((update) => [update.tab_ref, update]));
      contents.send(ipc.browser.onPointer.channel, [...latest.values()]);
    }
  });

  const stateBatch = coalesceOncePerFrame({
    send: (states: BrowserState[]) => {
      const latest = states.at(-1);
      const contents = liveContents();
      if (!latest || !contents) return;
      pointerBatch.flush();
      contents.send(ipc.browser.onState.channel, {
        ...latest,
        available: ready
      });
    }
  });

  function broadcastState(state: BrowserState | undefined = manager?.state()): void {
    if (!state) return;
    stateBatch.push(state);
  }

  function forwardChord(chord: AppChord): void {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.focus();
    window.webContents.send(ipc.browser.onChord.channel, chord);
  }

  function takeControl(tabRef: string): ReturnType<BrowserManager["setOwnership"]> | undefined {
    adapter?.cancel(tabRef);
    return manager?.setOwnership(tabRef, "user");
  }

  function create(): void {
    enablePasskeys(app);
    manager = new BrowserManager({
      session,
      onStateChange: broadcastState,
      onPointerChange: (update) => pointerBatch.push(update),
      createSurface: views.create,
      onPreviewFrame: (frame) => liveContents()?.send(ipc.browser.onPreviewFrame.channel, frame),
      cursorOverlay: cursor,
      onAppChord: forwardChord,
      downloadsDirectory: () => app.getPath("downloads"),
      residencyIntervalMs: 60_000,
      onTabSlept: (tabRef) => adapter?.release(tabRef),
      onTabClosed: (tabRef) => adapter?.release(tabRef),
      choosePasskey: createPasskeyChooser({
        dialog,
        openExternal: (url) => shell.openExternal(url),
        window: getWindow
      }),
      siteGrants: createSiteGrants({
        file: path.join(app.getPath("userData"), "browser-site-permissions.json")
      }),
      ...(blockedLoopbackPorts === undefined ? {} : { blockedLoopbackPorts })
    });
    manager.view.setPresented(presented);
  }

  const secretNotices = new Set<Notification>();

  function noticeTypedSecret({ origin }: { origin: string }): void {
    const { Notification: NotificationClass } = require("electron") as typeof import("electron");
    if (!NotificationClass.isSupported()) return;
    const native = new NotificationClass({
      title: "Arden stopped a saved password",
      body: `An agent tried to type your saved password for ${new URL(origin).host} as text, so its browser typing is off.`
    });
    secretNotices.add(native);
    native.on("close", () => secretNotices.delete(native));
    native.show();
  }

  async function initialize(): Promise<void> {
    try {
      const browserManager = manager;
      if (!browserManager) throw new Error("the tab manager was not created");
      const agentAdapter = new DirectCdpAdapter({ browserManager });
      adapter = agentAdapter;
      await agentAdapter.initialize();
      const { nativeImage } = require("electron") as typeof import("electron");
      toolHost = createBrowserToolHost({
        manager: agentManager(browserManager),
        adapter: agentAdapter,
        clipboard: clipboard ?? null,
        siteSecrets: () => siteSecrets,
        cardPayments: () => cardPayments,
        onTypedSecret: noticeTypedSecret,
        readTarget: createBrowserTargetReader({
          nativeImage,
          adapter: agentAdapter
        })
      });
      ready = true;
    } catch (error) {
      ready = false;
      adapter = null;
      toolHost = null;
      console.warn(`[arden browser] disabled: ${errorMessage(error)}`);
    }
    broadcastState();
  }

  async function execute(request: BrowserBrokerRequest): Promise<unknown> {
    if (!toolHost || !manager) {
      throw Object.assign(new Error("Arden Desktop browser is unavailable"), {
        code: "browser_unavailable",
        retryable: true
      });
    }
    const output = await toolHost.execute(request, { signal: request.signal });
    if (!manager.hasPendingPermissionRequests()) return output;
    return withPermissionRequests(output, agentManager(manager).listTabs(request.sessionId));
  }

  function registerIpc(ipcMain: IpcMain, trust: TrustPolicies<typeof ipc.browser>): void {
    defineHandlers(
      ipcMain,
      ipc.browser,
      {
        state: () => (manager ? { ...manager.state(), available: ready } : HIDDEN_STATE),
        captureStill: async (_event, tabRef) =>
          manager ? manager.view.captureStill(tabRef).catch(() => null) : null,
        setPlacements: (event, placements) =>
          manager?.view.setPlacements(placements, event.sender.getZoomFactor()),
        setPreviewTab: (_event, tabRef) => manager?.view.setPreviewTab(tabRef),
        setCursorTheme: (_event, theme) => {
          cursor.setTheme(theme);
          onCursorTheme?.(theme);
        },
        setContext: (_event, context) => {
          if (context === null) manager?.clearActiveContext();
          else manager?.setActiveContext(context.sessionId, context.snapshot);
          return true;
        },
        open: async (_event, value) => {
          if (!manager) throw new Error("Browser runtime is unavailable");
          return manager.createTab({
            profile_ref: value?.profile_ref ?? "default",
            url: value?.url ?? BLANK_PAGE,
            select: true,
            ownership: "user",
            ...(typeof value?.from_tab_ref === "string" ? { openerTabId: value.from_tab_ref } : {})
          });
        },
        select: (_event, tabRef) => manager?.selectTab(tabRef),
        close: (_event, tabRef) => {
          manager?.closeTab(tabRef);
          return true;
        },
        command: (_event, tabRef, command) => manager?.command(tabRef, command),
        navigate: (_event, tabRef, url) => manager?.navigate(tabRef, url),
        setOwnership: (_event, tabRef, ownership) =>
          ownership === "user" ? takeControl(tabRef) : manager?.setOwnership(tabRef, ownership),
        answerPermission: (_event, tabRef, answer) => {
          const tab = manager?.requireTab(tabRef);
          if (!manager || tab?.ownership !== "user") {
            throw new Error("Only a tab under Take control answers in the browser");
          }
          return manager.permissions.answer(tab, {
            requestRef: answer?.request_ref,
            origin: answer?.origin,
            permissions: answer?.permissions,
            answer: answer?.answer
          });
        },
        clearProfile: async (_event, profileRef) => {
          await manager?.clearProfile(profileRef);
          return true;
        },
        saveSiteSecret: async (_event, request) => {
          if (!siteSecrets) throw new Error("Secure storage is unavailable");
          return siteSecrets.save({
            origin: request?.origin,
            name: request?.name,
            value: request?.value,
            userName: request?.userName,
            onlyNew: request?.onlyNew === true
          });
        },
        listSiteSecrets: async () => (siteSecrets ? await siteSecrets.list() : []),
        deleteSiteSecret: async (_event, request) => {
          if (!siteSecrets) throw new Error("Secure storage is unavailable");
          return siteSecrets.remove({ origin: request?.origin, name: request?.name });
        }
      },
      trust
    );
  }

  function dispose(): void {
    adapter?.dispose();
    manager?.dispose();
    cursor.dispose();
    toolHost = null;
  }

  return {
    manager: () => manager,
    attachWindow: (window) => views.setWindow(window),
    setPresented: (next) => {
      presented = next;
      manager?.view.setPresented(next);
    },
    ready: () => ready,
    create,
    initialize,
    useSiteSecrets: (secrets) => {
      siteSecrets = secrets;
    },
    useCardPayments: (payments) => {
      cardPayments = payments;
    },
    findAgentTab: (sessionId, tabRef) => {
      if (!manager || !manager.hasSessionTab(sessionId, tabRef)) return undefined;
      let tab: BrowserTab;
      try {
        tab = manager.requireTab(tabRef);
      } catch {
        return undefined;
      }
      const guest = tab.guest;
      if (!guest || guest.isDestroyed() || tab.ownership !== "agent") return undefined;
      return {
        tab,
        guest,
        origin: URL.canParse(guest.getURL()) ? new URL(guest.getURL()).origin : "null"
      };
    },
    execute,
    registerIpc,
    dispose
  };
}
