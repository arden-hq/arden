const { agentManager } = require("./browser-card-gate.cjs");
const path = require("node:path");
const { BrowserManager } = require("./browser-manager.cjs");
const { createSiteGrants, withPermissionRequests } = require("./browser-permissions.cjs");
const { createBrowserViews } = require("./browser-views.cjs");
const { createPasskeyChooser, enablePasskeys } = require("./browser-passkeys.cjs");
const { createCursorOverlay } = require("./browser-cursor-overlay.cjs");
const { coalesceOncePerFrame } = require("./event-batch.cjs");
const { errorMessage } = require("./unknown.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

const HIDDEN_STATE = {
  visible: false,
  bounds: { x: 0, y: 0, width: 0, height: 0 },
  active_session_ref: null,
  tabs: [],
  available: false
};

/**
 * @param {{
 *   app: import("electron").App,
 *   session: typeof import("electron").session,
 *   WebContentsView: typeof import("electron").WebContentsView,
 *   dialog: Pick<import("electron").Dialog, "showMessageBox">,
 *   shell: Pick<import("electron").Shell, "openExternal">,
 *   getWindow: () => import("electron").BrowserWindow | null,
 * }} options
 */
function createDesktopBrowser({ app, session, WebContentsView, dialog, shell, getWindow }) {
  const views = createBrowserViews({ WebContentsView });
  const cursor = createCursorOverlay({
    WebContentsView,
    views,
    onUserInput: (tabRef) => takeControl(tabRef)
  });
  /** @type {InstanceType<typeof BrowserManager> | null} */
  let manager = null;
  /** @type {InstanceType<typeof import("./agent-browser-adapter.cjs").AgentBrowserAdapter> | null} */
  let adapter = null;
  /** @type {ReturnType<typeof import("./browser-tool-host.cjs").createBrowserToolHost> | null} */
  let toolHost = null;
  /** @type {ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets> | null} */
  let siteSecrets = null;
  /** @type {import("./browser-tool-host.cjs").BrowserCardPayments | null} */
  let cardPayments = null;
  let ready = false;
  let presented = false;

  function liveContents() {
    const window = getWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null;
    return window.webContents;
  }

  const pointerBatch = coalesceOncePerFrame({
    /** @param {{ tab_ref: string, pointer: import("./browser-tab.cjs").AgentPointer }[]} updates */
    send: (updates) => {
      const contents = liveContents();
      if (!contents) return;
      const latest = new Map(updates.map((update) => [update.tab_ref, update]));
      contents.send(ipc.browser.onPointer.channel, [...latest.values()]);
    }
  });

  /** @param {import("./browser-manager.cjs").BrowserState} [state] */
  function broadcastState(state = manager?.state()) {
    pointerBatch.flush();
    const contents = liveContents();
    if (!state || !contents) return;
    contents.send(ipc.browser.onState.channel, {
      ...state,
      available: ready
    });
  }

  /**
   * @param {import("./vendor/shared.cjs").AppChord} chord
   */
  function forwardChord(chord) {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.focus();
    window.webContents.send(ipc.browser.onChord.channel, chord);
  }

  /** @param {string} tabRef */
  function takeControl(tabRef) {
    adapter?.cancel(tabRef);
    return manager?.setOwnership(tabRef, "user");
  }

  function create() {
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
      choosePasskey: createPasskeyChooser({
        dialog,
        openExternal: (url) => shell.openExternal(url),
        window: getWindow
      }),
      siteGrants: createSiteGrants({
        file: path.join(app.getPath("userData"), "browser-site-permissions.json")
      })
    });
    manager.view.setPresented(presented);
  }

  /** Shown notices stay referenced until closed, or macOS may drop them. */
  const secretNotices = new Set();

  /**
   * @param {{ origin: string }} notice
   */
  function noticeTypedSecret({ origin }) {
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const native = new Notification({
      title: "Arden stopped a saved password",
      body: `An agent tried to type your saved password for ${new URL(origin).host} as text, so its browser typing is off.`
    });
    secretNotices.add(native);
    native.on("close", () => secretNotices.delete(native));
    native.show();
  }

  async function initialize() {
    const { AgentBrowserAdapter } = require("./agent-browser-adapter.cjs");
    const { resolveAgentBrowserBinary } = require("./agent-browser-runtime.cjs");
    const { createBrowserToolHost } = require("./browser-tool-host.cjs");
    const { createBrowserTargetReader } = require("./browser-target.cjs");
    try {
      const browserManager = manager;
      if (!browserManager) throw new Error("the tab manager was not created");
      const binaryPath = await resolveAgentBrowserBinary({ packaged: app.isPackaged });
      const agentAdapter = new AgentBrowserAdapter({
        binaryPath,
        browserManager,
        userDataPath: app.getPath("userData")
      });
      adapter = agentAdapter;
      await agentAdapter.initialize();
      toolHost = createBrowserToolHost({
        // The agent sees a tab handed over to the owner only as a payment tab and its shop.
        manager: agentManager(browserManager),
        adapter: agentAdapter,
        siteSecrets: () => siteSecrets,
        cardPayments: () => cardPayments,
        onTypedSecret: noticeTypedSecret,
        readTarget: createBrowserTargetReader({
          nativeImage: require("electron").nativeImage,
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

  /**
   * @param {import("./server-supervisor-config.cjs").BrowserBrokerRequest} request
   */
  async function execute(request) {
    if (!toolHost || !manager) {
      throw Object.assign(new Error("Arden Desktop browser is unavailable"), {
        code: "browser_unavailable",
        retryable: true
      });
    }
    manager.applyScope(request.scope);
    const output = await toolHost.execute(request, { signal: request.signal });
    return withPermissionRequests(output, agentManager(manager).listTabs(request.sessionId));
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.browser>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.browser,
      {
        state: () => (manager ? { ...manager.state(), available: ready } : HIDDEN_STATE),
        captureStill: async (_event, tabRef) =>
          manager ? manager.view.captureStill(tabRef).catch(() => null) : null,
        // The renderer measures in its own CSS pixels; window coordinates
        // differ by the page zoom factor (Cmd+= / Cmd+- persists per origin),
        // so an unscaled rect puts the native view off from where it was
        // measured.
        setPlacements: (event, placements) =>
          manager?.view.setPlacements(placements, event.sender.getZoomFactor()),
        setPreviewTab: (_event, tabRef) => manager?.view.setPreviewTab(tabRef),
        setCursorTheme: (_event, theme) => cursor.setTheme(theme),
        setContext: (_event, context) => {
          if (context === null) manager?.clearActiveContext();
          else manager?.setActiveContext(context.sessionId, context.snapshot);
          return true;
        },
        open: async (_event, value) => {
          if (!manager) throw new Error("Browser runtime is unavailable");
          // A tab made from another one (Duplicate tab) is created from it, so a tab handed over
          // to the owner for a card payment gives a handed-over tab (BrowserManager._registerTab).
          return manager.createTab({
            profile_ref: value?.profile_ref ?? "default",
            url: value?.url ?? "about:blank",
            select: true,
            ...(typeof value?.from_tab_ref === "string" ? { openerTabId: value.from_tab_ref } : {})
          });
        },
        select: (_event, tabRef) => manager?.selectTab(tabRef),
        close: (_event, tabRef) => {
          adapter?.release(tabRef);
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

  function dispose() {
    adapter?.dispose();
    manager?.dispose();
    cursor.dispose();
    toolHost = null;
  }

  return {
    manager: () => manager,
    /** @param {import("electron").BrowserWindow | null} window */
    attachWindow: (window) => views.setWindow(window),
    /** @param {boolean} next */
    setPresented: (next) => {
      presented = next;
      manager?.view.setPresented(next);
    },
    ready: () => ready,
    create,
    initialize,
    /** @param {ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>} secrets */
    useSiteSecrets: (secrets) => {
      siteSecrets = secrets;
    },
    /** @param {import("./browser-tool-host.cjs").BrowserCardPayments} payments */
    useCardPayments: (payments) => {
      cardPayments = payments;
    },
    /**
     * The agent's tab a pay card names, with its current origin, or undefined when it is gone, is
     * not this chat's, or the user has taken control of it.
     * @param {string} sessionId @param {string} tabRef
     */
    findAgentTab: (sessionId, tabRef) => {
      if (!manager || !manager.hasSessionTab(sessionId, tabRef)) return undefined;
      let tab;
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

module.exports = { createDesktopBrowser };
