import crypto from "node:crypto";
import type {
  DownloadItem,
  Event,
  WebContents,
  WebPreferences,
  session as SessionNamespace
} from "electron";
import type { BrowserScope } from "@arden-hq/protocol/browser-scope";
import { createAgentActivity } from "./browser-agent-activity.cjs";
import type { CursorOverlay } from "./browser-cursor-overlay.ts";
import {
  acceptBrowserDownload,
  createDownloadRegistry,
  type DownloadRegistry
} from "./browser-downloads.ts";
import { bindGuest } from "./browser-guest-binding.cjs";
import { navigationUrl } from "./browser-local-tab.cjs";
import { loadUntilReady } from "./browser-page-load.cjs";
import {
  createPermissionSpace,
  type PermissionSpace,
  type SiteGrants
} from "./browser-permissions.ts";
import {
  createProfile,
  normalizeProfileId,
  type BrowserProfile,
  type PasskeyChooser
} from "./browser-profiles.cjs";
import { residentTabs, sleepTab, tabsToUnload, wakeTab } from "./browser-residency.ts";
import { createBrowserScopes, parseScopeSnapshot } from "./browser-scope.cjs";
import type { PreviewFrame } from "./browser-screencast.cjs";
import {
  agentOwnsKeyboard,
  newTabRecord,
  pagePreferences,
  publicTab,
  syncMenuShortcuts,
  type AgentPointer,
  type BrowserTab
} from "./browser-tab.cjs";
import { TAB_OWNER } from "./browser-tab-values.cjs";
import { localPage } from "./browser-url-policy.cjs";
import { BrowserViewSync } from "./browser-view-sync.cjs";
import type { BrowserSurface } from "./browser-views.cjs";
import { appChord, type AppChord } from "./vendor/shared.cjs";

export type BrowserState = ReturnType<BrowserManager["state"]>;

const TAB_COMMAND = { back: "back", forward: "forward", reload: "reload" } as const;
type TabCommand = (typeof TAB_COMMAND)[keyof typeof TAB_COMMAND];

function isTabCommand(value: unknown, expected: TabCommand): boolean {
  return value === expected;
}

export interface BrowserManagerOptions {
  session?: typeof SessionNamespace;
  onStateChange?: (state: BrowserState) => void;
  onPointerChange?: (update: { tab_ref: string; pointer: AgentPointer }) => void;
  onPreviewFrame?: (frame: PreviewFrame) => void;
  onAppChord?: (chord: AppChord) => void;
  cursorOverlay?: Pick<CursorOverlay, "show" | "hide" | "prepareForDrive">;
  createSurface?: (webPreferences: WebPreferences, adopted?: WebContents) => BrowserSurface;
  downloadsDirectory?: () => string;
  residencyIntervalMs?: number;
  onTabSlept?: (tabRef: string) => void;
  siteGrants?: SiteGrants;
  choosePasskey?: PasskeyChooser;
}

export class BrowserManager {
  readonly _options: BrowserManagerOptions;
  readonly _profiles = new Map<string, BrowserProfile>();
  readonly _tabs = new Map<string, BrowserTab>();
  readonly view: InstanceType<typeof BrowserViewSync>;
  readonly _activity: ReturnType<typeof createAgentActivity>;
  readonly permissions: PermissionSpace<BrowserTab>;
  _activeSessionId: string | null = null;
  _activeScope: BrowserScope = { kind: "home" };
  _contextReady = true;
  readonly _scopes: ReturnType<typeof createBrowserScopes>;
  _nextTab = 1;
  readonly downloads: DownloadRegistry | null;
  readonly _residencyTimer: ReturnType<typeof setInterval> | null;

  constructor(options: BrowserManagerOptions = {}) {
    this._options = options;
    this.view = new BrowserViewSync({
      tabs: this._tabs,
      emit: () => this._emit(),
      wake: (tabRef) => this.wake(tabRef),
      onPreviewFrame: options.onPreviewFrame ?? (() => {}),
      cursorOverlay: options.cursorOverlay ?? null
    });
    this._activity = createAgentActivity({
      tabs: this._tabs,
      emit: () => this._emit(),
      view: this.view,
      onPointerChange: options.onPointerChange ?? (() => {})
    });
    this.permissions = createPermissionSpace(this._tabs, () => this._emit(), options.siteGrants);
    this._scopes = createBrowserScopes(this._tabs);
    this.downloads = options.downloadsDirectory
      ? createDownloadRegistry({ directory: options.downloadsDirectory })
      : null;
    this._residencyTimer = options.residencyIntervalMs
      ? setInterval(() => this.sweepResidency(), options.residencyIntervalMs)
      : null;
    this._residencyTimer?.unref?.();
  }

  ensureProfile(profileRef: unknown = "default"): BrowserProfile {
    const profileId = normalizeProfileId(profileRef);
    let profile = this._profiles.get(profileId);
    if (profile) return profile;
    if (!this._options.session) throw new Error("The browser needs Electron's session module");
    profile = createProfile(this._options.session, profileId, {
      permissions: this.permissions,
      tabOf: (contents) => this._tabOf(contents),
      ...(this._options.choosePasskey === undefined
        ? {}
        : { choosePasskey: this._options.choosePasskey }),
      ...(this.downloads
        ? {
            onDownload: (event: Event, item: DownloadItem, contents: WebContents) =>
              this._handleDownload(event, item, contents)
          }
        : {})
    });
    this._profiles.set(profileId, profile);
    return profile;
  }

  async createTab({
    profile_ref = "default",
    url = "about:blank",
    select = true,
    session_ref,
    openerTabId,
    signal
  }: {
    profile_ref?: unknown;
    url?: unknown;
    select?: boolean;
    session_ref?: unknown;
    openerTabId?: string;
    signal?: AbortSignal;
  } = {}): Promise<ReturnType<typeof publicTab>> {
    if (session_ref === undefined && openerTabId === undefined && !this._contextReady)
      throw new Error("Browser context is loading");
    const opener = openerTabId === undefined ? undefined : this.requireTab(openerTabId);
    const sessionId = session_ref === null ? null : this._activeSessionId;
    const profile = this.ensureProfile(opener?.profileId ?? profile_ref);
    const tab = this._registerTab({
      profile,
      sessionId: typeof session_ref === "string" && session_ref ? session_ref : sessionId,
      ...(openerTabId === undefined ? {} : { openerTabId }),
      select
    });
    return this._loadNewTab(tab, url, signal);
  }

  async openLocalPage(
    filePath: string,
    { sessionId, signal }: { sessionId?: string | null; signal?: AbortSignal } = {}
  ): Promise<ReturnType<typeof publicTab>> {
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

  async _loadNewTab(
    tab: BrowserTab,
    url: unknown,
    signal?: AbortSignal
  ): Promise<ReturnType<typeof publicTab>> {
    try {
      await this._loadTab(tab, url, {
        ...(signal === undefined ? {} : { signal }),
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

  _registerTab({
    profile,
    sessionId = null,
    select = true,
    openerTabId = null,
    localRoot = null,
    localPdf = false,
    adopted
  }: {
    profile: BrowserProfile;
    sessionId?: string | null;
    select?: boolean;
    openerTabId?: string | null;
    localRoot?: string | null;
    localPdf?: boolean;
    adopted?: WebContents;
  }): BrowserTab {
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

  _mount(tab: BrowserTab, adopted?: WebContents): WebContents {
    if (!this._options.createSurface) throw new Error("The browser needs Electron's view module");
    const profile = this.ensureProfile(tab.profileId);
    const surface = this._options.createSurface(pagePreferences(profile, tab.localPdf), adopted);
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
      this._options.onAppChord?.(chord);
    });
    this.view.syncCast(tab);
    return surface.contents;
  }

  _unmount(tab: BrowserTab): void {
    this.view.stopCast(tab.id);
    const surface = tab.surface;
    tab.surface = null;
    surface?.destroy();
  }

  _liveGuest(tab: BrowserTab): WebContents {
    if (!tab.guest || tab.guest.isDestroyed()) throw new Error("Browser tab is not mounted");
    return tab.guest;
  }

  applyScope(value: unknown): void {
    this._scopes.apply(parseScopeSnapshot(value));
    this._emit();
  }

  setActiveContext(sessionRef: string | null, snapshot: unknown): void {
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

  clearActiveContext(): void {
    this._contextReady = false;
    this.view.hidePlacements();
    this._emit();
  }

  selectTab(tabRef: string): ReturnType<typeof publicTab> {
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

  async navigate(
    tabRef: string,
    url: unknown,
    { signal }: { signal?: AbortSignal } = {}
  ): Promise<ReturnType<typeof publicTab>> {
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
    await this._loadTab(tab, url, {
      ...(signal === undefined ? {} : { signal }),
      localRoot: tab.localRoot
    });
    return publicTab(tab);
  }

  async _loadTab(
    tab: BrowserTab,
    url: unknown,
    options: { signal?: AbortSignal; userAgent?: string; localRoot?: string | null }
  ): Promise<void> {
    tab.loads += 1;
    try {
      await loadUntilReady(this._liveGuest(tab), url, options);
    } finally {
      tab.loads -= 1;
    }
  }

  sweepResidency(): string[] {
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
      this._options.onTabSlept?.(id);
      this._unmount(tab);
    }
    if (ids.length > 0) this._emit();
    return ids;
  }

  wake(tabRef: string, sessionRef?: string): Promise<void> | undefined {
    const tab = this._tabs.get(tabRef);
    if (!tab || (sessionRef !== undefined && !this.hasSessionTab(sessionRef, tabRef)))
      return undefined;
    tab.lastUsedAt = Date.now();
    if (!tab.sleeping) return tab.waking ?? undefined;
    tab.waking = wakeTab(tab, {
      emit: () => this._emit(),
      mount: () => this._mount(tab),
      load: (guest, url) => loadUntilReady(guest, url, { localRoot: tab.localRoot })
    });
    return tab.waking;
  }

  async command(tabRef: string, action: unknown): Promise<ReturnType<typeof publicTab>> {
    const tab = this.requireTab(tabRef);
    await this.wake(tab.id);
    const contents = tab.guest;
    if (!contents || contents.isDestroyed()) throw new Error("Browser tab is not mounted");
    if (isTabCommand(action, TAB_COMMAND.back) && contents.canGoBack()) contents.goBack();
    else if (isTabCommand(action, TAB_COMMAND.forward) && contents.canGoForward())
      contents.goForward();
    else if (isTabCommand(action, TAB_COMMAND.reload)) contents.reload();
    else if (!isTabCommand(action, TAB_COMMAND.back) && !isTabCommand(action, TAB_COMMAND.forward))
      throw new Error("Invalid browser command");
    return publicTab(tab);
  }

  setOwnership(tabRef: string, ownership: unknown): ReturnType<typeof publicTab> {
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

  closeTab(tabRef: string): void {
    this._removeTab(this.requireTab(tabRef));
  }

  _removeTab(tab: BrowserTab): void {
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

  allWebContents(): WebContents[] {
    return [...this._tabs.values()]
      .map((tab) => tab.guest)
      .filter((contents): contents is WebContents => contents !== null && !contents.isDestroyed());
  }

  async clearProfile(profileRef: unknown): Promise<void> {
    const profile = this.ensureProfile(profileRef);
    for (const tab of [...this._tabs.values()]) {
      if (tab.profileId === profile.id) this.closeTab(tab.id);
    }
    this.permissions.forget(profile.id);
    await profile.session.clearStorageData();
    await profile.session.clearCache();
    await profile.session.cookies.flushStore();
  }

  requireTab(tabRef: string): BrowserTab {
    const tab = this._tabs.get(tabRef);
    if (!tab) throw new Error(`Unknown browser tab reference: ${tabRef}`);
    return tab;
  }

  listTabs(sessionRef?: string | null): Array<ReturnType<typeof publicTab>> {
    const tabs =
      sessionRef === undefined ? [...this._tabs.values()] : this._scopes.forSession(sessionRef);
    return tabs.map(publicTab);
  }

  state(): ReturnType<InstanceType<typeof BrowserViewSync>["paneState"]> & {
    active_session_ref: string | null;
    tabs: Array<ReturnType<typeof publicTab>>;
    all_tabs: Array<ReturnType<typeof publicTab>>;
  } {
    return {
      ...this.view.paneState(),
      active_session_ref: this._activeSessionId,
      tabs: this._activeTabs().map(publicTab),
      all_tabs: this.listTabs()
    };
  }

  dispose(): void {
    clearInterval(this._residencyTimer ?? undefined);
    for (const tab of this._tabs.values()) {
      if (tab.surface) this._unmount(tab);
      else if (tab.guest && !tab.guest.isDestroyed()) tab.guest.close();
    }
    this._tabs.clear();
    this.view.dispose();
    this._activity.clear();
  }

  hasSessionTab(sessionRef: string, tabRef: string): boolean {
    return this._scopes.hasSessionTab(sessionRef, tabRef);
  }

  _activeTabs(): BrowserTab[] {
    if (!this._contextReady) return [];
    return this._activeSessionId !== null &&
      this._scopes.scopeOfSession(this._activeSessionId) === undefined
      ? this._scopes.forSession(this._activeSessionId)
      : this._scopes.forScope(this._activeScope);
  }

  acquireAgentActivity(tabRef: string, action?: unknown): () => void {
    return this._activity.acquire(this.requireTab(tabRef), action);
  }

  reportAgentPointer(tabRef: string, event?: { x?: unknown; y?: unknown; type?: unknown }): void {
    this._activity.reportPointer(this.requireTab(tabRef), event);
  }

  noteAgentUse(sessionId: string | null, tabRef?: string): void {
    this._activity.noteUse(sessionId, tabRef);
  }

  _tabOf(contents: WebContents | undefined): BrowserTab | undefined {
    if (!contents) return undefined;
    const page = contents.hostWebContents ?? contents;
    return [...this._tabs.values()].find((candidate) => candidate.guest === page);
  }

  _handleDownload(event: Event, item: DownloadItem, contents: WebContents): void {
    acceptBrowserDownload({
      tab: this._tabOf(contents),
      downloads: this.downloads,
      event,
      item,
      agentUseAt: this._activity.useAt
    });
  }

  _emit(): void {
    this._options.onStateChange?.(this.state());
  }
}
