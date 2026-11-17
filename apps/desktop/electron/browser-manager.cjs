const { handOver } = require("./browser-cdp-bridge.cjs");
const { noteBrowserUse } = require("./browser-downloads.cjs");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isOneOf } = require("./unknown.cjs");
const { createDownloadRegistry, acceptBrowserDownload } = require("./browser-downloads.cjs");
const { residentTabs, sleepTab, tabsToUnload, wakeTab } = require("./browser-residency.cjs");
const { localPage, normalizeBrowserUrl, tabUrl } = require("./browser-url-policy.cjs");
const { bindLocalTab, navigationUrl } = require("./browser-local-tab.cjs");
const { createPermissionSpace, permissionView } = require("./browser-permissions.cjs");
const { createProfile, normalizeProfileId } = require("./browser-profiles.cjs");
const { appChord } = require("./vendor/shared.cjs");
const { parsePlacements, resolvePlacements } = require("./browser-placements.cjs");
const { createScreencast, castMode } = require("./browser-screencast.cjs");
const { captureBrowserPane, captureBrowserStill } = require("./browser-capture.cjs");
const { cutText } = require("./vendor/std.cjs");
const { createBrowserScopes, parseScopeSnapshot } = require("./browser-scope.cjs");

/** @typedef {import("electron").WebContents} WebContents */
/** @typedef {{ x: number, y: number, type: "move" | "press" | "release" | "scroll", sequence: number }} AgentPointer */
/** @typedef {import("./browser-profiles.cjs").BrowserProfile} BrowserProfile */
/**
 * @typedef {{
 *   id: string,
 *   profileId: string,
 *   sessionId: string | null,
 *   lastAgentSessionId: string | null,
 *   directScope: import("@arden-hq/protocol/browser-scope").BrowserScope,
 *   guest: WebContents | null,
 *   surface: import("./browser-views.cjs").BrowserSurface | null,
 *   selected: boolean,
 *   ownership: "agent" | "user",
 *   revision: number,
 *   openerTabId: string | null,
 *   faviconUrl: string | null,
 *   agentActive: boolean,
 *   agentAction: string | null,
 *   agentActivitySequence: number,
 *   agentActivityAt: number,
 *   agentPointer: AgentPointer | null,
 *   agentPointerSequence: number,
 *   viewScale: number,
 *   loadedOnce: boolean,
 *   localRoot: string | null,
 *   localPdf: boolean,
 *   sleeping: import("./browser-residency.cjs").SleepingPage | null,
 *   waking: Promise<void> | null,
 *   lastUsedAt: number,
 *   loads: number,
 *   permissionRequest: import("./browser-permissions.cjs").PermissionRequest | null,
 *   onceGrant: import("./browser-permissions.cjs").PermissionTab["onceGrant"],
 *   cardShop: string | null,
 * }} BrowserTab
 */
/** @typedef {ReturnType<typeof publicTab>} PublicTab */
/** @typedef {ReturnType<BrowserManager["state"]>} BrowserState */

const STILL_TIMEOUT_MS = 1500;
const POINTER_TYPES = new Set(/** @type {const} */ (["move", "press", "release", "scroll"]));

/**
 * @param {BrowserProfile} profile @param {boolean} plugins
 * @returns {import("electron").WebPreferences}
 */
function pagePreferences(profile, plugins) {
  return {
    session: profile.session,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    // Chromium's PDF viewer is a plugin. Only a PDF the person opened from
    // a file link gets it, and that tab never leaves its folder (see
    // `tabUrl`), so no web page or agent tab ever runs with plugins on.
    plugins,
    // A hidden page that is throttled never paints for a screenshot. It
    // starts free so its first load finishes; `did-stop-loading` hands it
    // back to throttling unless the agent is in it (see _bindGuest).
    backgroundThrottling: false,
    // Navigation would otherwise move the window's keyboard focus into the
    // view and steal the composer's caret.
    focusOnNavigation: false
  };
}

/** @param {BrowserTab} tab */
function agentOwnsKeyboard(tab) {
  return tab.agentActive && tab.ownership === "agent";
}

/** @param {BrowserTab} tab */
function publicTab(tab) {
  const contents = tab.guest;
  const live = contents && !contents.isDestroyed();
  const sleeping = tab.sleeping;
  return {
    tab_ref: tab.id,
    profile_ref: tab.profileId,
    title: sleeping ? sleeping.title : (live && contents.getTitle()) || "New tab",
    url: sleeping ? sleeping.url : (live && contents.getURL()) || "about:blank",
    loading: !sleeping && (!live || contents.isLoading()),
    sleeping: sleeping !== null,
    favicon_url: tab.faviconUrl,
    selected: tab.selected,
    ownership: tab.ownership,
    revision: tab.revision,
    session_ref: tab.sessionId,
    agent_active: tab.agentActive,
    agent_action: tab.agentAction,
    agent_activity_sequence: tab.agentActivitySequence,
    agent_activity_at: tab.agentActivityAt,
    agent_pointer: tab.agentPointer ? { ...tab.agentPointer } : null,
    permission_request: permissionView(tab.permissionRequest)
  };
}

class BrowserManager {
  processes() {
    return [...this._tabs.values()].flatMap((tab) => {
      if (!tab.guest || tab.guest.isDestroyed()) return [];
      return [
        {
          pid: tab.guest.getOSProcessId(),
          sessionId: tab.sessionId,
          title: tab.guest.getTitle() || "Browser page"
        }
      ];
    });
  }

  /**
   * @param {{
   *   session?: typeof import("electron").session,
   *   onStateChange?: (state: BrowserState) => void,
   *   onPointerChange?: (update: { tab_ref: string, pointer: AgentPointer }) => void,
   *   onPreviewFrame?: (frame: import("./browser-screencast.cjs").PreviewFrame) => void,
   *   onAppChord?: (chord: import("./vendor/shared.cjs").AppChord) => void,
   *   cursorOverlay?: { show: (target: import("./browser-cursor-overlay.cjs").CursorTarget) => void, hide: () => void },
   *   createSurface?: (webPreferences: import("electron").WebPreferences, adopted?: WebContents) => import("./browser-views.cjs").BrowserSurface,
   *   downloadsDirectory?: () => string,
   *   residencyIntervalMs?: number,
   *   onTabSlept?: (tabRef: string) => void,
   *   siteGrants?: ReturnType<typeof import("./browser-permissions.cjs").createSiteGrants>,
   *   choosePasskey?: import("./browser-profiles.cjs").PasskeyChooser,
   * }} [options]
   */
  constructor({
    session,
    onStateChange = () => {},
    onPointerChange = () => {},
    onAppChord = () => {},
    onPreviewFrame = () => {},
    cursorOverlay,
    createSurface,
    downloadsDirectory,
    residencyIntervalMs,
    onTabSlept = () => {},
    siteGrants,
    choosePasskey
  } = {}) {
    this._session = session;
    this._onStateChange = onStateChange;
    this._onPointerChange = onPointerChange;
    this._onAppChord = onAppChord;
    /** @type {string | null} */
    this._previewTab = null;
    this._presented = true;
    this._screencast = createScreencast({ onFrame: onPreviewFrame });
    this._createSurface = createSurface;
    this._cursorOverlay = cursorOverlay ?? null;
    /** @type {Map<string, { result: Promise<{ data_url: string, width: number, height: number } | null>, signal: AbortSignal }>} */
    this._stillsTaking = new Map();
    /** @type {Map<string, BrowserProfile>} */
    this._profiles = new Map();
    /** @type {Map<string, BrowserTab>} */
    this._tabs = new Map();
    this.permissions = createPermissionSpace(this._tabs, () => this._emit(), siteGrants);
    /** @type {Map<string, import("./browser-placements.cjs").ViewPlacement>} */
    this._placements = new Map();
    /** @type {Map<string, number>} */
    this._agentActivity = new Map();
    /** @type {string | null} */
    this._activeSessionId = null;
    /** @type {import("@arden-hq/protocol/browser-scope").BrowserScope} */
    this._activeScope = { kind: "home" };
    this._contextReady = true;
    this._scopes = createBrowserScopes(this._tabs);
    this._nextTab = 1;
    /** @type {Map<string, number>} */
    this._agentUseAt = new Map();
    this.downloads = downloadsDirectory
      ? createDownloadRegistry({ directory: downloadsDirectory })
      : null;
    this._onTabSlept = onTabSlept;
    this._choosePasskey = choosePasskey;
    this._residencyTimer = residencyIntervalMs
      ? setInterval(() => this.sweepResidency(), residencyIntervalMs)
      : null;
    this._residencyTimer?.unref?.();
  }

  /** @param {unknown} [profileRef] @returns {BrowserProfile} */
  ensureProfile(profileRef = "default") {
    const profileId = normalizeProfileId(profileRef);
    let profile = this._profiles.get(profileId);
    if (profile) return profile;
    if (!this._session) throw new Error("The browser needs Electron's session module");
    profile = createProfile(this._session, profileId, {
      permissions: this.permissions,
      tabOf: (contents) => this._tabOf(contents),
      choosePasskey: this._choosePasskey,
      onDownload: this.downloads
        ? (event, item, contents) => this._handleDownload(event, item, contents)
        : undefined
    });
    this._profiles.set(profileId, profile);
    return profile;
  }

  /**
   * @param {{ profile_ref?: unknown, url?: unknown, select?: boolean, session_ref?: unknown, openerTabId?: string, signal?: AbortSignal }} [options]
   */
  async createTab({
    profile_ref = "default",
    url = "about:blank",
    select = true,
    session_ref,
    openerTabId,
    signal
  } = {}) {
    if (session_ref === undefined && openerTabId === undefined && !this._contextReady)
      throw new Error("Browser context is loading");
    const opener = openerTabId === undefined ? undefined : this.requireTab(openerTabId);
    const sessionId = session_ref === null ? null : this._activeSessionId;
    const profile = this.ensureProfile(opener?.profileId ?? profile_ref);
    const tab = this._registerTab({
      profile,
      sessionId: typeof session_ref === "string" && session_ref ? session_ref : sessionId,
      openerTabId,
      select
    });
    return this._loadNewTab(tab, url, signal);
  }

  /**
   * @param {string} filePath an absolute path, already checked by the caller
   * @param {{ sessionId?: string | null, signal?: AbortSignal }} [options]
   */
  async openLocalPage(filePath, { sessionId, signal } = {}) {
    if (sessionId === undefined && !this._contextReady)
      throw new Error("Browser context is loading");
    const profile = this.ensureProfile("default");
    const page = localPage(filePath);
    const tab = this._registerTab({
      profile,
      sessionId: sessionId === undefined ? this._activeSessionId : sessionId,
      localRoot: page.localRoot,
      localPdf: page.localPdf
    });
    return this._loadNewTab(tab, page.url, signal);
  }

  /** @param {BrowserTab} tab @param {unknown} url @param {AbortSignal} [signal] */
  async _loadNewTab(tab, url, signal) {
    try {
      await this._loadTab(tab, url, {
        signal,
        userAgent: this.ensureProfile(tab.profileId).session.getUserAgent(),
        localRoot: tab.localRoot
      });
    } catch (error) {
      this.closeTab(tab.id);
      throw error;
    }
    this._emit();
    return publicTab(tab);
  }

  /**
   * @param {{ profile: BrowserProfile, sessionId?: string | null, select?: boolean, openerTabId?: string | null, localRoot?: string | null, localPdf?: boolean, adopted?: WebContents }} options
   */
  _registerTab({
    profile,
    sessionId = null,
    select = true,
    openerTabId = null,
    localRoot = null,
    localPdf = false,
    adopted
  }) {
    const id = `browser-tab-${this._nextTab++}-${crypto.randomBytes(4).toString("hex")}`;
    const opener = openerTabId === null ? undefined : this.requireTab(openerTabId);
    /** @type {BrowserTab} */
    const tab = {
      id,
      profileId: profile.id,
      sessionId: opener === undefined ? sessionId : opener.sessionId,
      lastAgentSessionId: null,
      directScope: opener?.directScope ?? this._activeScope,
      guest: null,
      surface: null,
      selected: false,
      ownership: opener?.ownership ?? "agent",
      revision: 0,
      openerTabId,
      faviconUrl: null,
      agentActive: false,
      agentAction: null,
      agentActivitySequence: 0,
      agentActivityAt: 0,
      agentPointer: null,
      agentPointerSequence: 0,
      viewScale: 1,
      loadedOnce: false,
      localRoot,
      localPdf,
      sleeping: null,
      waking: null,
      lastUsedAt: Date.now(),
      loads: 0,
      permissionRequest: null,
      onceGrant: null,
      // Set by `handOverTab` (browser-card-gate.cjs); a tab the page of a handed-over tab opens is
      // born handed over.
      cardShop: opener?.cardShop ?? null
    };
    this._tabs.set(id, tab);
    this._mount(tab, adopted);
    if (select) this.selectTab(id);
    this._emit();
    return tab;
  }

  /**
   * @param {BrowserTab} tab
   * @param {WebContents} [adopted] the page Chromium made for a `window.open`
   * @returns {WebContents}
   */
  _mount(tab, adopted) {
    if (!this._createSurface) throw new Error("The browser needs Electron's view module");
    const profile = this.ensureProfile(tab.profileId);
    const surface = this._createSurface(pagePreferences(profile, tab.localPdf), adopted);
    tab.surface = surface;
    tab.viewScale = 1;
    tab.loadedOnce = false;
    this._bindGuest(tab, surface.contents);
    // Keys the agent sends through CDP fire this event too; while a command
    // is in flight in a tab the agent drives, they are the agent's and go to
    // the page.
    surface.contents.on("before-input-event", (event, input) => {
      if (agentOwnsKeyboard(tab)) return;
      const chord = appChord(input, process.platform);
      if (!chord) return;
      event.preventDefault();
      this._onAppChord(chord);
    });
    this._syncCast(tab);
    return surface.contents;
  }

  /** @param {BrowserTab} tab */
  _unmount(tab) {
    this._screencast.stop(tab.id);
    const surface = tab.surface;
    tab.surface = null;
    surface?.destroy();
  }

  /** @param {BrowserTab} tab @returns {WebContents} */
  _liveGuest(tab) {
    if (!tab.guest || tab.guest.isDestroyed()) throw new Error("Browser tab is not mounted");
    return tab.guest;
  }

  /** @param {BrowserTab} tab @param {WebContents} contents */
  _bindGuest(tab, contents) {
    tab.guest = contents;
    // Every page a handed-over tab shows (after waking, or a page it opened) is handed over too.
    if (tab.cardShop !== null) handOver(contents);
    const profile = this.ensureProfile(tab.profileId);
    contents.setUserAgent?.(profile.session.getUserAgent());

    const update = () => this._emit();
    const revise = () => {
      tab.revision += 1;
      this._emit();
    };
    contents.on("page-title-updated", update);
    contents.on("page-favicon-updated", (_event, favicons) => {
      const favicon = favicons.find((value) => {
        try {
          const url = new URL(value);
          return value.length <= 2_048 && (url.protocol === "http:" || url.protocol === "https:");
        } catch {
          return false;
        }
      });
      tab.faviconUrl = favicon ?? null;
      this._emit();
    });
    contents.on("did-start-loading", update);
    contents.on("did-stop-loading", revise);
    // A navigation that swaps the render process comes back throttled, which
    // would stop a hidden page's painting (and the card's picture of it).
    contents.once("did-stop-loading", () => {
      tab.loadedOnce = true;
    });
    contents.on("did-stop-loading", () => this._syncThrottling(tab));
    contents.on("did-navigate", () => this._syncThrottling(tab));
    contents.on("did-navigate", revise);
    bindLocalTab(contents, tab);
    contents.on("did-navigate", (_event, url) => this.permissions.pageChanged(tab, url));
    contents.on("did-navigate-in-page", revise);
    contents.on("render-process-gone", revise);
    /** @param {{ preventDefault(): void }} event @param {string} target */
    const validateNavigation = (event, target) => {
      try {
        tabUrl(tab, target);
      } catch {
        event.preventDefault();
      }
    };
    contents.on("will-navigate", (event, target) => {
      validateNavigation(event, target);
      if (tab.localPdf && /^https?:/i.test(target)) {
        void this.createTab({ url: target, openerTabId: tab.id }).catch(() => undefined);
      }
    });
    contents.on("will-redirect", validateNavigation);
    contents.once("destroyed", () => {
      if (tab.guest === contents) this._handleDestroyedTab(tab);
    });
    // A link to a new tab and a `window.open` popup both open as a tab of
    // this Chat, never as a window of their own. Chromium makes the page and
    // the tab adopts it: loading its URL again would drop the opener, a POST
    // body and the WindowProxy that sign-in and payment callbacks use.
    contents.setWindowOpenHandler((details) => {
      try {
        normalizeBrowserUrl(details.url);
      } catch {
        return { action: "deny" };
      }
      if (details.disposition === "other") return { action: "deny" };
      return {
        action: "allow",
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: pagePreferences(profile, false) },
        createWindow: (options) => {
          // Electron hands over the page it made here; its types leave it out.
          const adopted = /** @type {{ webContents?: WebContents }} */ (options).webContents;
          if (!adopted) throw new Error("Chromium made no page for the new tab");
          this._registerTab({
            profile,
            select: details.disposition !== "background-tab",
            openerTabId: tab.id,
            adopted
          });
          this._emit();
          return adopted;
        }
      };
    });

    this._syncMenuShortcuts(tab);
    this._emit();
  }

  /** @param {unknown} value */
  applyScope(value) {
    this._scopes.apply(parseScopeSnapshot(value));
    this._emit();
  }

  /** @param {string | null} sessionRef @param {unknown} snapshot */
  setActiveContext(sessionRef, snapshot) {
    const parsed = parseScopeSnapshot(snapshot);
    if (sessionRef !== null && !parsed.sessionIds.includes(sessionRef)) {
      throw new Error("Browser context does not include this Chat");
    }
    this.applyScope(parsed);
    this._activeSessionId = sessionRef;
    this._activeScope = parsed.scope;
    this._contextReady = true;
    this._emit();
  }

  clearActiveContext() {
    this._contextReady = false;
    this.hidePlacements();
    this._emit();
  }

  /**
   * @param {unknown} placements @param {number} [zoom] the renderer's page zoom factor
   */
  setPlacements(placements, zoom = 1) {
    const before = this._paneState();
    this._placements = resolvePlacements(parsePlacements(placements), zoom);
    for (const tab of this._tabs.values()) {
      this._placeTab(tab);
      this._syncStream(tab);
      if (tab.sleeping && this._placements.get(tab.id)?.visible) {
        void this.wake(tab.id)?.catch(() => undefined);
      }
    }
    const after = this._paneState();
    this._syncCursor();
    if (JSON.stringify(before) !== JSON.stringify(after)) this._emit();
  }

  _syncCursor() {
    const overlay = this._cursorOverlay;
    if (!overlay) return;
    if (!this._presented) {
      overlay.hide();
      return;
    }
    for (const [tabRef, placement] of this._placements) {
      if (placement.surface !== "pane" || !placement.visible) continue;
      const tab = this._tabs.get(tabRef);
      if (!tab?.surface || tab.sleeping || tab.ownership !== "agent" || !tab.agentActive) continue;
      if (!tab.agentPointer) continue;
      overlay.show({
        tabRef,
        bounds: placement.bounds,
        scale: placement.scale,
        pointer: tab.agentPointer,
        label: tab.agentAction ?? ""
      });
      return;
    }
    overlay.hide();
  }

  hidePlacements() {
    this.setPlacements([]);
    this.setPreviewTab(null);
  }

  /** @param {BrowserTab} tab */
  _placeTab(tab) {
    // Resizing after the host stops presenting leaves Chromium with an old
    // compositor surface: even an explicit native capture then stalls. Keep
    // the actual viewport/input scale until restore applies the latest desire.
    if (!this._presented) return;
    const placement = this._placements.get(tab.id) ?? null;
    if (placement?.visible) {
      tab.viewScale = placement.scale;
      tab.surface?.place(placement);
    } else if (this._previewTab === tab.id) {
      tab.viewScale = 1;
      tab.surface?.park();
    } else {
      tab.viewScale = 1;
      tab.surface?.place(placement);
    }
  }

  /**
   * @param {unknown} tabRef
   */
  setPreviewTab(tabRef) {
    const next = typeof tabRef === "string" && this._tabs.has(tabRef) ? tabRef : null;
    const previous = this._previewTab;
    if (next === previous) return;
    this._previewTab = next;
    const before = previous === null ? undefined : this._tabs.get(previous);
    if (before) this._syncCast(before);
    const after = next === null ? undefined : this._tabs.get(next);
    if (after) this._syncCast(after);
    if (after?.sleeping) void this.wake(after.id)?.catch(() => undefined);
  }

  /**
   * @param {boolean} presented
   */
  setPresented(presented) {
    if (this._presented === presented) return;
    this._presented = presented;
    for (const tab of this._tabs.values()) this._syncCast(tab);
    this._syncCursor();
  }

  /** @param {BrowserTab} tab */
  _syncCast(tab) {
    this._syncStream(tab);
    this._syncThrottling(tab);
    this._placeTab(tab);
  }

  /**
   * @param {BrowserTab} tab
   */
  _syncStream(tab) {
    const contents = tab.guest;
    const hasPage = !!tab.surface && !!contents && !contents.isDestroyed();
    const mode = castMode({
      hasPage,
      presented: this._presented,
      isPreviewTab: this._previewTab === tab.id,
      agentActive: tab.agentActive,
      visibleInPane: this._placements.get(tab.id)?.visible === true
    });
    if (mode === "none" || !contents) this._screencast.stop(tab.id);
    else this._screencast.start(tab.id, contents, mode);
  }

  /**
   * @param {BrowserTab} tab
   */
  _syncThrottling(tab) {
    const contents = tab.guest;
    if (!contents || contents.isDestroyed()) return;
    const free =
      !tab.loadedOnce ||
      tab.agentActive ||
      (this._presented && this._previewTab === tab.id) ||
      this._stillsTaking.get(tab.id)?.signal.aborted === false;
    contents.setBackgroundThrottling?.(!free);
  }

  _paneState() {
    for (const placement of this._placements.values()) {
      if (placement.surface === "pane" && placement.visible)
        return { visible: true, bounds: { ...placement.bounds } };
    }
    return { visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } };
  }

  /** @param {string} tabRef */
  selectTab(tabRef) {
    const next = this.requireTab(tabRef);
    const peers = this._scopes.peers(next);
    const current = peers.find((tab) => tab.selected);
    const now = Date.now();
    if (current) current.lastUsedAt = now;
    next.lastUsedAt = now;
    if (next.sleeping) void this.wake(next.id)?.catch(() => undefined);
    if (current === next) return publicTab(next);
    for (const tab of peers) tab.selected = false;
    next.selected = true;
    this._emit();
    return publicTab(next);
  }

  /** @param {string} tabRef @param {unknown} url @param {{ signal?: AbortSignal }} [options] */
  async navigate(tabRef, url, { signal } = {}) {
    const tab = this.requireTab(tabRef);
    await tab.waking?.catch(() => undefined);
    tab.lastUsedAt = Date.now();
    if (tab.localPdf) throw new Error("This tab shows a local file and cannot navigate");
    navigationUrl(tab, url);
    if (tab.sleeping) {
      this._mount(tab);
      tab.sleeping = null;
      this._emit();
    }
    await this._loadTab(tab, url, { signal, localRoot: tab.localRoot });
    return publicTab(tab);
  }

  /**
   * @param {BrowserTab} tab @param {unknown} url
   * @param {{ signal?: AbortSignal, userAgent?: string, localRoot?: string | null }} options
   */
  async _loadTab(tab, url, options) {
    tab.loads += 1;
    try {
      await this._loadUntilReady(this._liveGuest(tab), url, options);
    } finally {
      tab.loads -= 1;
    }
  }

  sweepResidency() {
    const ids = tabsToUnload(
      residentTabs(
        [...this._tabs.values()],
        this._activeTabs().find((tab) => tab.selected) ?? null
      ),
      Date.now()
    );
    for (const id of ids) {
      const tab = this._tabs.get(id);
      const guest = tab && sleepTab(tab);
      if (!tab || !guest) continue;
      this.permissions.end(tab);
      this._onTabSlept(id);
      this._unmount(tab);
    }
    if (ids.length > 0) this._emit();
    return ids;
  }

  /**
   * @param {string} tabRef @param {string} [sessionRef]
   * @returns {Promise<void> | undefined}
   */
  wake(tabRef, sessionRef) {
    const tab = this._tabs.get(tabRef);
    if (!tab || (sessionRef !== undefined && !this.hasSessionTab(sessionRef, tabRef))) return;
    tab.lastUsedAt = Date.now();
    if (!tab.sleeping) return tab.waking ?? undefined;
    tab.waking = wakeTab(tab, {
      emit: () => this._emit(),
      mount: () => this._mount(tab),
      load: (guest, url) => this._loadUntilReady(guest, url, { localRoot: tab.localRoot })
    });
    return tab.waking;
  }

  /**
   * @param {WebContents} contents
   * @param {unknown} url
   * @param {{ signal?: AbortSignal, userAgent?: string, localRoot?: string | null }} [options]
   */
  async _loadUntilReady(contents, url, { signal, userAgent, localRoot = null } = {}) {
    const target = normalizeBrowserUrl(url, localRoot);
    if (signal?.aborted) throw this._navigationAbortError();

    await new Promise((/** @type {(value?: unknown) => void} */ resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        contents.removeListener("dom-ready", onReady);
        contents.removeListener("did-fail-load", onFailed);
        signal?.removeEventListener("abort", onAbort);
      };
      /** @param {(value?: unknown) => void} callback @param {unknown} [value] */
      const settle = (callback, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        callback(value);
      };
      const onReady = () => settle(resolve);
      /** @param {unknown} _event @param {number} errorCode @param {string} errorDescription @param {string} validatedUrl @param {boolean} isMainFrame */
      const onFailed = (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
        if (isMainFrame === false) return;
        const detail = errorDescription || `Navigation failed (${errorCode ?? "unknown"})`;
        settle(reject, new Error(`${detail} loading '${validatedUrl || target}'`));
      };
      const onAbort = () => {
        contents.stop?.();
        settle(reject, this._navigationAbortError());
      };

      contents.once("dom-ready", onReady);
      contents.on("did-fail-load", onFailed);
      signal?.addEventListener("abort", onAbort, { once: true });

      let load;
      try {
        load = contents.loadURL(target, userAgent ? { userAgent } : undefined);
      } catch (error) {
        settle(reject, error);
        return;
      }
      // Static/about pages and test doubles can complete without emitting
      // dom-ready. Dynamic pages may keep loadURL pending long after their DOM
      // is usable, so dom-ready is the primary browser_open milestone.
      Promise.resolve(load).then(
        () => settle(resolve),
        (error) => settle(reject, error)
      );
    });
  }

  _navigationAbortError() {
    const error = new Error("Browser navigation was cancelled");
    error.name = "AbortError";
    return error;
  }

  /** @param {string} tabRef @param {unknown} action */
  async command(tabRef, action) {
    const tab = this.requireTab(tabRef);
    await this.wake(tab.id);
    const contents = tab.guest;
    if (!contents || contents.isDestroyed()) throw new Error("Browser tab is not mounted");
    if (action === "back" && contents.canGoBack()) contents.goBack();
    else if (action === "forward" && contents.canGoForward()) contents.goForward();
    else if (action === "reload") contents.reload();
    else if (action !== "back" && action !== "forward" && action !== "reload")
      throw new Error("Invalid browser command");
    return publicTab(tab);
  }

  /**
   * Keys the agent sends over CDP that the page leaves unhandled would reach
   * the macOS app menu (About, Close, Quit, Hide), because Chromium gives
   * them an os_event. While the agent drives the tab the menu is off; the
   * page still gets every key. The flag lives on the WebContents, so it holds
   * across navigations. Call after any change to agentActive or ownership.
   * @param {BrowserTab} tab
   */
  _syncMenuShortcuts(tab) {
    const contents = tab.guest;
    if (contents && !contents.isDestroyed())
      contents.setIgnoreMenuShortcuts(agentOwnsKeyboard(tab));
  }

  /** @param {string} tabRef @param {unknown} ownership */
  setOwnership(tabRef, ownership) {
    if (ownership !== "agent" && ownership !== "user") throw new Error("Invalid browser ownership");
    const tab = this.requireTab(tabRef);
    if (tab.ownership === ownership) return publicTab(tab);
    tab.ownership = ownership;
    this._syncMenuShortcuts(tab);
    if (ownership === "user") tab.agentPointer = null;
    this._syncCursor();
    tab.revision += 1;
    this._emit();
    return publicTab(tab);
  }

  /** @param {string} tabRef */
  closeTab(tabRef) {
    const tab = this.requireTab(tabRef);
    const wasSelected = tab.selected;
    this.permissions.end(tab);
    this._tabs.delete(tab.id);
    this._agentActivity.delete(tab.id);
    this._placements.delete(tab.id);
    if (this._previewTab === tab.id) this._previewTab = null;
    this._syncCursor();
    if (tab.surface) this._unmount(tab);
    else if (tab.guest && !tab.guest.isDestroyed()) tab.guest.close();
    if (wasSelected) {
      const successor = this._scopes.peers(tab)[0];
      if (successor) successor.selected = true;
    }
    this._emit();
  }

  allWebContents() {
    return [...this._tabs.values()]
      .map((tab) => tab.guest)
      .filter(
        /** @returns {contents is WebContents} */ (contents) =>
          contents !== null && !contents.isDestroyed()
      );
  }

  /** @param {unknown} profileRef */
  async clearProfile(profileRef) {
    const profile = this.ensureProfile(profileRef);
    for (const tab of [...this._tabs.values()]) {
      if (tab.profileId === profile.id) this.closeTab(tab.id);
    }
    this.permissions.forget(profile.id);
    await profile.session.clearStorageData();
    await profile.session.clearCache();
    await profile.session.cookies.flushStore();
  }

  /** @param {string} tabRef */
  requireTab(tabRef) {
    const tab = this._tabs.get(tabRef);
    if (!tab) throw new Error(`Unknown browser tab reference: ${tabRef}`);
    return tab;
  }

  /** @param {string | null} [sessionRef] */
  listTabs(sessionRef) {
    const tabs =
      sessionRef === undefined ? [...this._tabs.values()] : this._scopes.forSession(sessionRef);
    return tabs.map(publicTab);
  }

  state() {
    return {
      ...this._paneState(),
      active_session_ref: this._activeSessionId,
      tabs: this._activeTabs().map(publicTab),
      all_tabs: this.listTabs()
    };
  }

  dispose() {
    clearInterval(this._residencyTimer ?? undefined);
    for (const tab of this._tabs.values()) {
      if (tab.surface) this._unmount(tab);
      else if (tab.guest && !tab.guest.isDestroyed()) tab.guest.close();
    }
    this._tabs.clear();
    this._placements.clear();
    this._agentActivity.clear();
    this._cursorOverlay?.hide();
  }

  /** @param {string} sessionRef @param {string} tabRef */
  hasSessionTab(sessionRef, tabRef) {
    return this._scopes.hasSessionTab(sessionRef, tabRef);
  }

  _activeTabs() {
    if (!this._contextReady) return [];
    return this._activeSessionId !== null &&
      this._scopes.scopeOfSession(this._activeSessionId) === undefined
      ? this._scopes.forSession(this._activeSessionId)
      : this._scopes.forScope(this._activeScope);
  }

  /** @param {string} tabRef @param {unknown} [action] */
  acquireAgentActivity(tabRef, action = "Working in browser") {
    const tab = this.requireTab(tabRef);
    const count = this._agentActivity.get(tab.id) ?? 0;
    this._agentActivity.set(tab.id, count + 1);
    tab.lastUsedAt = Date.now();
    tab.agentAction = cutText(String(action || "Working in browser"), 120);
    this.noteAgentUse(tab.sessionId);
    if (count === 0) {
      tab.agentActive = true;
      this._syncMenuShortcuts(tab);
      tab.agentActivitySequence += 1;
      tab.agentActivityAt = Date.now();
      tab.guest?.setBackgroundThrottling?.(false);
      this._syncStream(tab);
    }
    this._emit();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.noteAgentUse(tab.sessionId);
      tab.lastUsedAt = Date.now();
      const current = this._agentActivity.get(tab.id) ?? 0;
      const next = Math.max(0, current - 1);
      if (next === 0) {
        this._agentActivity.delete(tab.id);
        tab.agentActive = false;
        this._syncMenuShortcuts(tab);
        tab.agentAction = null;
        tab.agentPointer = null;
        this._syncStream(tab);
        this._syncThrottling(tab);
        this._syncCursor();
      } else {
        this._agentActivity.set(tab.id, next);
      }
      this._emit();
    };
  }

  /** @param {WebContents | undefined} contents */
  _tabOf(contents) {
    if (!contents) return undefined;
    const page = contents.hostWebContents ?? contents;
    return [...this._tabs.values()].find((candidate) => candidate.guest === page);
  }

  /** @param {string | null} sessionId @param {string} [tabRef] */
  noteAgentUse(sessionId, tabRef) {
    noteBrowserUse(this._agentUseAt, this._tabs, sessionId, tabRef);
  }

  /**
   * @param {import("electron").Event} event @param {import("electron").DownloadItem} item @param {WebContents} contents
   */
  _handleDownload(event, item, contents) {
    acceptBrowserDownload({
      tab: this._tabOf(contents),
      downloads: this.downloads,
      event,
      item,
      agentUseAt: this._agentUseAt
    });
  }

  /** @param {string} tabRef @param {{ x?: unknown, y?: unknown, type?: unknown }} [event] */
  reportAgentPointer(tabRef, event = {}) {
    const tab = this.requireTab(tabRef);
    if (!tab.agentActive || tab.ownership === "user") return;
    const x = Number(event.x);
    const y = Number(event.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const type = isOneOf(POINTER_TYPES, event.type) ? event.type : "move";
    tab.agentPointerSequence += 1;
    tab.agentPointer = { x, y, type, sequence: tab.agentPointerSequence };
    this._onPointerChange({ tab_ref: tab.id, pointer: { ...tab.agentPointer } });
    this._syncCursor();
  }

  /**
   *  @param {string} tabRef
   *  @returns {Promise<{ data_url: string, width: number, height: number } | null>}
   */
  captureStill(tabRef) {
    const existing = this._stillsTaking.get(tabRef);
    if (existing) return existing.result;
    const tab = this._tabs.get(tabRef);
    const contents = tab?.guest;
    if (!contents || contents.isDestroyed()) return Promise.resolve(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STILL_TIMEOUT_MS);
    const operation = captureBrowserStill(contents, {
      signal: controller.signal,
      viewScale: tab?.viewScale ?? 1
    });
    const capture = operation
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
        if (this._stillsTaking.get(tabRef) === reservation) this._stillsTaking.delete(tabRef);
        if (tab) this._syncThrottling(tab);
      });
    const reservation = { result: capture, signal: controller.signal };
    this._stillsTaking.set(tabRef, reservation);
    if (tab) this._syncThrottling(tab);
    return capture;
  }

  /**
   *  @returns {Promise<{ image: import("electron").NativeImage, bounds: { x: number, y: number, width: number, height: number } } | null>}
   */
  async capturePane() {
    return captureBrowserPane(this._placements, this._tabs);
  }

  /** @param {BrowserTab} tab */
  _handleDestroyedTab(tab) {
    if (!this._tabs.has(tab.id)) return;
    this.permissions.end(tab);
    const wasSelected = tab.selected;
    this._tabs.delete(tab.id);
    this._agentActivity.delete(tab.id);
    this._placements.delete(tab.id);
    this._syncCursor();
    if (tab.surface) this._unmount(tab);
    if (wasSelected) {
      const successor = this._scopes.peers(tab)[0];
      if (successor) successor.selected = true;
    }
    this._emit();
  }

  _emit() {
    this._onStateChange(this.state());
  }
}

module.exports = { BrowserManager };
