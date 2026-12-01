/** @typedef {import("./ipc-contract-types.cjs").Trust} Trust */

const IPC_KIND = Object.freeze({ invoke: "invoke", send: "send", event: "event" });
const HELPER_DOMAIN = /** @type {const} */ ("permissionHelper");

/**
 * @template {number} A
 * @template {Trust} [T="app"]
 * @param {string} channel
 * @param {A} arity
 * @param {T} [trust]
 * @returns {import("./ipc-contract-types.cjs").Invoke<A, T>}
 */
const invoke = (channel, arity, trust) => ({
  kind: IPC_KIND.invoke,
  channel,
  arity,
  trust: trust ?? /** @type {T} */ ("app")
});

/**
 * @template {number} A
 * @template {Trust} [T="app"]
 * @param {string} channel
 * @param {A} arity
 * @param {T} [trust]
 * @returns {import("./ipc-contract-types.cjs").Send<A, T>}
 */
const send = (channel, arity, trust) => ({
  kind: IPC_KIND.send,
  channel,
  arity,
  trust: trust ?? /** @type {T} */ ("app")
});

/**
 * @param {string} channel
 * @returns {import("./ipc-contract-types.cjs").Push}
 */
const event = (channel) => ({ kind: IPC_KIND.event, channel });

/** @type {import("./ipc-contract-types.cjs").DesktopContract} */
const ipcContract = {
  developer: {
    state: invoke("developer:state", 0, "developer"),
    command: invoke("developer:command", 1, "developer"),
    onState: event("developer:state"),
    onTogglePanel: event("developer:toggle-panel")
  },
  feedback: {
    list: invoke("feedback:list", 0, "main-frame"),
    submit: invoke("feedback:submit", 1, "main-frame"),
    retry: invoke("feedback:retry", 1, "main-frame"),
    remove: invoke("feedback:remove", 1, "main-frame"),
    capture: invoke("feedback:capture", 1, "main-frame"),
    problemLog: invoke("feedback:problem-log", 0, "main-frame")
  },
  app: {
    reload: invoke("app:reload", 0),
    quit: invoke("app:quit", 0),
    openAtLogin: invoke("app:open-at-login", 0),
    setOpenAtLogin: invoke("app:set-open-at-login", 1)
  },
  permissions: {
    status: invoke("permissions:status", 0, "permissions"),
    guide: invoke("permissions:guide", 1, "permissions"),
    recheck: invoke("permissions:recheck", 0, "permissions"),
    dismiss: invoke("permissions:dismiss", 0, "permissions"),
    ask: invoke("permissions:ask", 1, "permissions"),
    reopen: invoke("permissions:reopen", 0, "permissions"),
    onChanged: event("permissions:changed")
  },
  permissionHelper: {
    reveal: invoke("permissions:reveal", 0, "permissions"),
    drag: send("permissions:drag", 0, "permission-helper"),
    onDragFailed: event("permissions:drag-failed")
  },
  service: {
    state: invoke("service:state", 0),
    onState: event("service:state"),
    onProviderChange: event("service:provider-changed"),
    restart: invoke("service:restart", 0),
    ready: invoke("service:ready", 0),
    access: invoke("service:access", 0),
    about: invoke("service:about", 0),
    download: invoke("service:download", 0),
    onReportProblem: event("service:report-problem")
  },
  mcp: {
    clientState: invoke("mcp:client-state", 1),
    importClient: invoke("mcp:import-client", 1)
  },
  google: {
    importClient: invoke("google:import-client", 0)
  },
  update: {
    status: invoke("update:status", 0),
    act: invoke("update:act", 1),
    setAutomatic: invoke("update:set-automatic", 1),
    releaseHistory: invoke("update:release-history", 0),
    onStatus: event("update:status-changed"),
    onNotice: event("update:notice")
  },
  codex: {
    status: invoke("codex:status", 0),
    signIn: invoke("codex:sign-in", 0),
    signOut: invoke("codex:sign-out", 0),
    onStatus: event("codex:status-changed")
  },
  window: {
    isPresented: invoke("window:is-presented", 0),
    onPresentationChange: event("window:presentation-changed"),
    isFullScreen: invoke("window:isFullScreen", 0),
    onFullScreenChange: event("window:fullscreen-changed"),
    syncZoom: invoke("window:sync-zoom", 0),
    setZoomLevel: invoke("window:set-zoom-level", 1),
    onTrackpadScrollBegin: event("window:trackpad-scroll-begin"),
    onTrackpadScrollEnd: event("window:trackpad-scroll-end")
  },
  dialog: {
    pickDirectory: invoke("dialog:pick-directory", 0)
  },
  terminal: {
    open: invoke("terminal:open", 1, "main-window"),
    list: invoke("terminal:list", 1, "main-window"),
    write: invoke("terminal:write", 2, "main-window"),
    resize: invoke("terminal:resize", 3, "main-window"),
    close: invoke("terminal:close", 1, "main-window"),
    accessibility: invoke("terminal:accessibility", 0, "main-window"),
    onAccessibilityChange: event("terminal:accessibility-changed"),
    onEvent: event("terminal:event")
  },
  shell: {
    openPath: invoke("shell:open-path", 1),
    showItemInFolder: invoke("shell:show-item-in-folder", 1)
  },
  files: {
    readText: invoke("files:read-text", 1),
    attach: invoke("files:attach", 1)
  },
  links: {
    setOpenBehavior: invoke("links:setOpenBehavior", 1),
    openLocalPage: invoke("links:openLocalPage", 1),
    openExternal: invoke("links:openExternal", 1)
  },
  clipboard: {
    writeText: invoke("clipboard:write", 1)
  },
  browser: {
    state: invoke("browser:state", 0),
    setPlacements: send("browser:setPlacements", 1, "main-window"),
    setCursorTheme: send("browser:setCursorTheme", 1, "main-window"),
    setContext: invoke("browser:setContext", 1),
    open: invoke("browser:open", 1),
    select: invoke("browser:select", 1),
    close: invoke("browser:close", 1),
    command: invoke("browser:command", 2),
    navigate: invoke("browser:navigate", 2),
    setOwnership: invoke("browser:ownership", 2),
    answerPermission: invoke("browser:answerPermission", 2),
    clearProfile: invoke("browser:clearProfile", 1),
    saveSiteSecret: invoke("browser:saveSiteSecret", 1, "main-window"),
    listSiteSecrets: invoke("browser:listSiteSecrets", 0, "main-window"),
    deleteSiteSecret: invoke("browser:deleteSiteSecret", 1, "main-window"),
    setPreviewTab: send("browser:setPreviewTab", 1, "main-window"),
    onPreviewFrame: event("browser:previewFrame"),
    captureStill: invoke("browser:captureStill", 1),
    onChord: event("browser:chord"),
    onState: event("browser:state"),
    onPointer: event("browser:pointer")
  },
  vault: {
    listKeys: invoke("vault:listKeys", 0, "main-window"),
    saveKey: invoke("vault:saveKey", 1, "main-window"),
    deleteKey: invoke("vault:deleteKey", 1, "main-window"),
    showSaved: invoke("vault:showSaved", 1, "main-window"),
    listContacts: invoke("vault:listContacts", 0, "main-window"),
    saveContact: invoke("vault:saveContact", 1, "main-window"),
    deleteContact: invoke("vault:deleteContact", 1, "main-window"),
    listCards: invoke("vault:listCards", 0, "main-window"),
    addCard: invoke("vault:addCard", 1, "main-window"),
    changeCard: invoke("vault:changeCard", 1, "main-window"),
    deleteCard: invoke("vault:deleteCard", 1, "main-window"),
    canPayWithCard: invoke("vault:canPayWithCard", 0, "main-window"),
    payWithCard: invoke("vault:payWithCard", 1, "main-window"),
    allowCardFrame: invoke("vault:allowCardFrame", 1, "main-window")
  },
  contextMenu: {
    describe: send("context-menu:target", 1),
    onCommand: event("context-menu:command")
  },
  favicons: {
    get: invoke("favicons:get", 1)
  },
  quickCapture: {
    close: invoke("quick:close", 0),
    setShortcut: invoke("quick:setShortcut", 1),
    onSummon: event("quick:summon"),
    onDismiss: event("quick:dismiss")
  },
  handCapture: {
    setShortcut: invoke("hand:set-shortcut", 1, "main-window")
  },
  speech: {
    prepare: invoke("speech:prepare", 0, "main-window"),
    transcribe: invoke("speech:transcribe", 1, "main-window")
  },
  handNote: {
    settle: invoke("hand:settle", 0),
    close: invoke("hand:close", 0),
    openChat: invoke("hand:open-chat", 1),
    openScreenRecording: invoke("hand:open-screen-recording", 0),
    onPresent: event("hand:present"),
    onCancel: event("hand:cancel")
  },
  haptic: {
    tick: send("haptic:tick", 0)
  },
  notch: {
    setHit: send("notch:set-hit", 1),
    setTyping: invoke("notch:set-typing", 1),
    inFront: invoke("notch:in-front", 0),
    setShown: invoke("notch:set-shown", 1, "main-window"),
    openChat: invoke("notch:open-chat", 1),
    decide: invoke("notch:decide", 1),
    listening: send("notch:listening", 0, "main-window"),
    onDecision: event("notch:decision"),
    onGeometry: event("notch:geometry"),
    onCancel: event("notch:cancel")
  },
  aside: {
    status: invoke("aside:status", 0),
    start: invoke("aside:start", 1),
    stop: invoke("aside:stop", 0),
    finish: invoke("aside:finish", 1),
    ask: invoke("aside:ask", 1),
    handoff: invoke("aside:handoff", 1),
    reset: invoke("aside:reset", 0),
    setKey: invoke("aside:set-key", 1, "main-window"),
    clearKey: invoke("aside:clear-key", 0, "main-window"),
    setChord: invoke("aside:set-chord", 1, "main-window"),
    setMuted: invoke("aside:set-muted", 1),
    resize: invoke("aside:resize", 1),
    captureScreen: invoke("aside:capture-screen", 0),
    close: invoke("aside:close", 0),
    openChat: invoke("aside:open-chat", 1),
    onEvent: event("aside:event")
  },
  notifications: {
    show: invoke("notify:show", 1, "main-window"),
    onOpen: event("notify:open")
  },
  dock: {
    setChats: send("dock:set-chats", 1, "main-window"),
    onNewChat: event("dock:new-chat"),
    onOpenChat: event("dock:open-chat")
  },
  go: {
    setSpaces: send("go:set-spaces", 1, "main-window"),
    onNavigate: event("go:navigate")
  },
  boot: {
    mark: send("boot:mark", 1, "main-window")
  }
};

/** @type {import("./ipc-contract-types.cjs").Surfaces} */
const surfaces = {
  ardenDesktop: {
    flat: false,
    domains: /** @type {(keyof typeof ipcContract)[]} */ (Object.keys(ipcContract)).filter(
      (domain) => domain !== HELPER_DOMAIN
    )
  },
  permissionHelper: { flat: true, domains: ["permissions", HELPER_DOMAIN] }
};

const SURFACE_ARGUMENT = "--arden-ipc-surface=";

/** @param {import("./ipc-contract-types.cjs").SurfaceName} name */
function surfaceArgument(name) {
  const surface = surfaces[name];
  const domains = Object.fromEntries(
    surface.domains.map((domain) => [
      domain,
      Object.fromEntries(
        Object.entries(ipcContract[domain]).map(([method, spec]) => [
          method,
          spec.kind === IPC_KIND.event
            ? [spec.kind, spec.channel]
            : [spec.kind, spec.channel, spec.arity]
        ])
      )
    ])
  );
  return `${SURFACE_ARGUMENT}${JSON.stringify({ name, flat: surface.flat, domains })}`;
}

/**
 * @template {import("./ipc-contract-types.cjs").Domain} Domain
 * @template InvokeEvent, SendEvent
 * @param {import("./ipc-contract-types.cjs").IpcHandlerRegistry<InvokeEvent, SendEvent>} ipcMain
 * @param {Domain} domain
 * @param {import("./ipc-contract-types.cjs").HandlersOf<Domain, NoInfer<InvokeEvent>, NoInfer<SendEvent>>} handlers
 * @param {import("./ipc-contract-types.cjs").TrustPolicies<Domain, NoInfer<InvokeEvent | SendEvent>>} trust
 */
function defineHandlers(ipcMain, domain, handlers, trust) {
  /** @typedef {InvokeEvent | SendEvent} IpcEvent */
  const byMethod =
    /** @type {Readonly<Record<string, (event: IpcEvent, ...args: unknown[]) => unknown>>} */ (
      handlers
    );
  const policies =
    /** @type {Readonly<Partial<Record<import("./ipc-contract-types.cjs").Trust, (event: IpcEvent) => void>>>} */ (
      trust
    );
  /** @type {[string, import("./ipc-contract-types.cjs").Request][]} */
  const requests = [];
  for (const [method, spec] of Object.entries(domain)) {
    if (spec.kind !== IPC_KIND.event) requests.push([method, spec]);
  }
  const missing = requests
    .filter(([method]) => typeof byMethod[method] !== "function")
    .map(([method]) => method);
  const unknown = Object.keys(handlers).filter(
    (method) => !requests.some(([name]) => name === method)
  );
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `IPC handlers disagree with the contract (missing: ${missing.join(", ") || "none"}; unknown: ${unknown.join(", ") || "none"})`
    );
  }
  const removals = requests.map(([method, spec]) => {
    const admit = policies[spec.trust];
    if (typeof admit !== "function")
      throw new Error(`No "${spec.trust}" trust policy for ${spec.channel}`);
    const handler = byMethod[method];
    if (spec.kind === IPC_KIND.invoke) {
      ipcMain.handle(spec.channel, (event, ...args) => {
        admit(event);
        return handler(event, ...args);
      });
      return () => ipcMain.removeHandler(spec.channel);
    }
    /** @type {(event: SendEvent, ...args: unknown[]) => void} */
    const listener = (event, ...args) => {
      try {
        admit(event);
      } catch {
        return;
      }
      handler(event, ...args);
    };
    ipcMain.on(spec.channel, listener);
    return () => ipcMain.removeListener(spec.channel, listener);
  });
  return () => {
    for (const remove of removals) remove();
  };
}

/** @param {(event: import("electron").IpcMainInvokeEvent) => boolean} isTrustedSender */
const mainFrameTrust = (isTrustedSender) => ({
  /** @param {import("electron").IpcMainInvokeEvent} event */
  "main-frame": (event) => {
    if (!isTrustedSender(event) || event.senderFrame !== event.sender.mainFrame)
      throw new Error("Untrusted sender");
  }
});

module.exports = { ipcContract, surfaceArgument, defineHandlers, mainFrameTrust };
