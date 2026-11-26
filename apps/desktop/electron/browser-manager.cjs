const crypto = require("node:crypto");
const { acceptBrowserDownload, createDownloadRegistry } = require("./browser-downloads.cjs");
const { residentTabs, sleepTab, tabsToUnload, wakeTab } = require("./browser-residency.cjs");
const { localPage } = require("./browser-url-policy.cjs");
const { navigationUrl } = require("./browser-local-tab.cjs");
const { createPermissionSpace } = require("./browser-permissions.cjs");
const { createProfile, normalizeProfileId } = require("./browser-profiles.cjs");
const { appChord } = require("./vendor/shared.cjs");
const { createBrowserScopes, parseScopeSnapshot } = require("./browser-scope.cjs");
const { createAgentActivity } = require("./browser-agent-activity.cjs");
const { bindGuest } = require("./browser-guest-binding.cjs");
const { loadUntilReady } = require("./browser-page-load.cjs");
const { BrowserViewSync } = require("./browser-view-sync.cjs");
const {
  agentOwnsKeyboard,
  newTabRecord,
  pagePreferences,
  publicTab,
  syncMenuShortcuts
} = require("./browser-tab.cjs");
const { TAB_OWNER } = require("./browser-tab-values.cjs");

/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */
/** @typedef {import("./browser-tab.cjs").AgentPointer} AgentPointer */
/** @typedef {import("./browser-profiles.cjs").BrowserProfile} BrowserProfile */
/** @typedef {import("electron").WebContents} WebContents */
/** @typedef {ReturnType<BrowserManager["state"]>} BrowserState */

const TAB_COMMAND = Object.freeze({ back: "back", forward: "forward", reload: "reload" });

class BrowserManager {
  /**
   * @param {{
   *   session?: typeof import("electron").session,
   *   onStateChange?: (state: BrowserState) => void,
   *   onPointerChange?: (update: { tab_ref: string, pointer: AgentPointer }) => void,
   *   onPreviewFrame?: (frame: import("./browser-screencast.cjs").PreviewFrame) => void,
   *   onAppChord?: (chord: import("./vendor/shared.cjs").AppChord) => void,
   *   cursorOverlay?: Pick<ReturnType<typeof import("./browser-cursor-overlay.cjs").createCursorOverlay>, "show" | "hide" | "prepareForDrive">,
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
    this._onAppChord = onAppChord;
    this._createSurface = createSurface;
    /** @type {Map<string, BrowserProfile>} */
    this._profiles = new Map();
    /** @type {Map<string, BrowserTab>} */
    this._tabs = new Map();
    this.view = new BrowserViewSync({
      tabs: this._tabs,
      emit: () => this._emit(),
      wake: (tabRef) => this.wake(tabRef),
      onPreviewFrame,
      cursorOverlay: cursorOverlay ?? null
    });
    this._activity = createAgentActivity({
      tabs: this._tabs,
      emit: () => this._emit(),
      view: this.view,
      onPointerChange
    });
    this.permissions = createPermissionSpace(this._tabs, () => this._emit(), siteGrants);
    /** @type {string | null} */
    this._activeSessionId = null;
    /** @type {import("@arden-hq/protocol/browser-scope").BrowserScope} */
    this._activeScope = { kind: "home" };
    this._contextReady = true;
    this._scopes = createBrowserScopes(this._tabs);
    this._nextTab = 1;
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
    const tab = newTabRecord({
      id,
      profileId: profile.id,
      sessionId,
      openerTabId,
      opener: openerTabId === null ? undefined : this.requireTab(openerTabId),
      activeScope: this._activeScope,
      localRoot,
      localPdf
    });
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
    bindGuest(
      {
        profile,
        emit: () => this._emit(),
        syncThrottling: (target) => this.view.syncThrottling(target),
        permissions: this.permissions,
        openTab: (options) => this.createTab(options),
        adoptTab: (options) => this._registerTab(options),
        destroyed: (target) => this._removeTab(target)
      },
      tab,
      surface.contents
    );
    surface.contents.on("before-input-event", (event, input) => {
      if (agentOwnsKeyboard(tab)) return;
      const chord = appChord(input);
      if (!chord) return;
      event.preventDefault();
      this._onAppChord(chord);
    });
    this.view.syncCast(tab);
    return surface.contents;
  }

  /** @param {BrowserTab} tab */
  _unmount(tab) {
    this.view.stopCast(tab.id);
    const surface = tab.surface;
    tab.surface = null;
    surface?.destroy();
  }

  /** @param {BrowserTab} tab @returns {WebContents} */
  _liveGuest(tab) {
    if (!tab.guest || tab.guest.isDestroyed()) throw new Error("Browser tab is not mounted");
    return tab.guest;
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
    this.view.hidePlacements();
    this._emit();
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
      await loadUntilReady(this._liveGuest(tab), url, options);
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
      load: (guest, url) => loadUntilReady(guest, url, { localRoot: tab.localRoot })
    });
    return tab.waking;
  }

  /** @param {string} tabRef @param {unknown} action */
  async command(tabRef, action) {
    const tab = this.requireTab(tabRef);
    await this.wake(tab.id);
    const contents = tab.guest;
    if (!contents || contents.isDestroyed()) throw new Error("Browser tab is not mounted");
    if (action === TAB_COMMAND.back && contents.canGoBack()) contents.goBack();
    else if (action === TAB_COMMAND.forward && contents.canGoForward()) contents.goForward();
    else if (action === TAB_COMMAND.reload) contents.reload();
    else if (action !== TAB_COMMAND.back && action !== TAB_COMMAND.forward)
      throw new Error("Invalid browser command");
    return publicTab(tab);
  }

  /** @param {string} tabRef @param {unknown} ownership */
  setOwnership(tabRef, ownership) {
    if (ownership !== TAB_OWNER.agent && ownership !== TAB_OWNER.user)
      throw new Error("Invalid browser ownership");
    const tab = this.requireTab(tabRef);
    if (tab.ownership === ownership) return publicTab(tab);
    tab.ownership = ownership;
    syncMenuShortcuts(tab);
    if (ownership === TAB_OWNER.user) tab.agentPointer = null;
    this.view.syncCursor();
    tab.revision += 1;
    this._emit();
    return publicTab(tab);
  }

  /** @param {string} tabRef */
  closeTab(tabRef) {
    this._removeTab(this.requireTab(tabRef));
  }

  /** @param {BrowserTab} tab */
  _removeTab(tab) {
    if (!this._tabs.has(tab.id)) return;
    const wasSelected = tab.selected;
    this.permissions.end(tab);
    this._tabs.delete(tab.id);
    this._activity.forget(tab.id);
    this.view.forget(tab.id);
    this.view.syncCursor();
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
      ...this.view.paneState(),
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
    this.view.dispose();
    this._activity.clear();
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
  acquireAgentActivity(tabRef, action) {
    return this._activity.acquire(this.requireTab(tabRef), action);
  }

  /** @param {string} tabRef @param {{ x?: unknown, y?: unknown, type?: unknown }} [event] */
  reportAgentPointer(tabRef, event) {
    this._activity.reportPointer(this.requireTab(tabRef), event);
  }

  /** @param {string | null} sessionId @param {string} [tabRef] */
  noteAgentUse(sessionId, tabRef) {
    this._activity.noteUse(sessionId, tabRef);
  }

  /** @param {WebContents | undefined} contents */
  _tabOf(contents) {
    if (!contents) return undefined;
    const page = contents.hostWebContents ?? contents;
    return [...this._tabs.values()].find((candidate) => candidate.guest === page);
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
      agentUseAt: this._activity.useAt
    });
  }

  _emit() {
    this._onStateChange(this.state());
  }
}

module.exports = { BrowserManager };
