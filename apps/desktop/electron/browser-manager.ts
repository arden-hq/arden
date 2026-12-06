import crypto from "node:crypto";
import type {
  DownloadItem,
  Event,
  WebContents,
  WebPreferences,
  session as SessionNamespace
} from "electron";
import type { BrowserScope } from "@arden-hq/protocol/browser-scope";
import { handOver } from "./browser-cdp-adapter.ts";
import type { CursorOverlay } from "./browser-cursor-overlay.ts";
import {
  acceptBrowserDownload,
  createDownloadRegistry,
  noteBrowserUse,
  type DownloadRegistry
} from "./browser-downloads.ts";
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
  POINTER_TYPE,
  POINTER_TYPES,
  publicTab,
  syncMenuShortcuts,
  type AgentPointer,
  type BrowserTab
} from "./browser-tab.cjs";
import {
  BLANK_PAGE,
  htmlPagePath,
  localPage,
  mayLoadFile,
  normalizeBrowserUrl,
  tabUrl
} from "./browser-url-policy.cjs";
import { BrowserViewSync } from "./browser-view-sync.cjs";
import type { BrowserSurface } from "./browser-views.cjs";
import { isOneOf } from "./unknown.cjs";
import { appChord, type AppChord } from "./vendor/shared.cjs";
import { cutText } from "./vendor/std.cjs";

const DEFAULT_ACTION = "Working in browser";
const ACTION_LIMIT = 120;
const FAVICON_URL_LIMIT = 2_048;
const FAVICON_PROTOCOLS = new Set(["https:"]);

function navigationUrl(
  tab: { localRoot: string | null; localPdf: boolean },
  value: unknown,
  blockedLoopbackPorts: ReadonlySet<number> | null = null
) {
  const url = tabUrl(tab, value, blockedLoopbackPorts);
  if (url.startsWith("file:")) htmlPagePath(url);
  return url;
}

function navigationAbortError(): Error {
  const error = new Error("Browser navigation was cancelled");
  error.name = "AbortError";
  return error;
}

async function loadUntilReady(
  contents: WebContents,
  url: unknown,
  {
    signal,
    userAgent,
    localRoot = null,
    blockedLoopbackPorts = null
  }: {
    signal?: AbortSignal | undefined;
    userAgent?: string | undefined;
    localRoot?: string | null;
    blockedLoopbackPorts?: ReadonlySet<number> | null;
  } = {}
): Promise<void> {
  const target = normalizeBrowserUrl(url, localRoot, blockedLoopbackPorts);
  if (signal?.aborted) throw navigationAbortError();
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      contents.removeListener("dom-ready", onReady);
      contents.removeListener("did-fail-load", onFailed);
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onReady = () => settle(() => resolve());
    const onFailed = (
      _event: unknown,
      errorCode: number,
      errorDescription: string,
      validatedUrl: string,
      isMainFrame: boolean
    ) => {
      if (isMainFrame === false) return;
      const detail = errorDescription || `Navigation failed (${errorCode ?? "unknown"})`;
      settle(() => reject(new Error(`${detail} loading '${validatedUrl || target}'`)));
    };
    const onAbort = () => {
      contents.stop?.();
      settle(() => reject(navigationAbortError()));
    };
    contents.once("dom-ready", onReady);
    contents.on("did-fail-load", onFailed);
    signal?.addEventListener("abort", onAbort, { once: true });
    let load: Promise<void>;
    try {
      load = contents.loadURL(target, userAgent ? { userAgent } : undefined);
    } catch (error) {
      settle(() => reject(error));
      return;
    }
    Promise.resolve(load).then(
      () => settle(() => resolve()),
      (error) => settle(() => reject(error))
    );
  });
}

function createAgentActivity({
  tabs,
  emit,
  view,
  onPointerChange
}: {
  tabs: Map<string, BrowserTab>;
  emit: () => void;
  view: InstanceType<typeof BrowserViewSync>;
  onPointerChange: (update: { tab_ref: string; pointer: AgentPointer }) => void;
}) {
  const holds = new Map<string, number>();
  const useAt = new Map<string, number>();
  const noteUse = (sessionId: string | null, tabRef?: string) =>
    noteBrowserUse(useAt, tabs, sessionId, tabRef);
  function acquire(tab: BrowserTab, action: unknown = DEFAULT_ACTION) {
    const count = holds.get(tab.id) ?? 0;
    holds.set(tab.id, count + 1);
    tab.lastUsedAt = Date.now();
    tab.agentAction = cutText(String(action || DEFAULT_ACTION), ACTION_LIMIT);
    noteUse(tab.sessionId);
    if (count === 0) {
      tab.agentActive = true;
      syncMenuShortcuts(tab);
      tab.agentActivitySequence += 1;
      tab.agentActivityAt = Date.now();
      tab.guest?.setBackgroundThrottling?.(false);
      view.syncStream(tab);
    }
    emit();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      noteUse(tab.sessionId);
      tab.lastUsedAt = Date.now();
      const next = Math.max(0, (holds.get(tab.id) ?? 0) - 1);
      if (next === 0) {
        holds.delete(tab.id);
        tab.agentActive = false;
        tab.agentReleasedAt = Date.now();
        syncMenuShortcuts(tab);
        tab.agentAction = null;
        tab.agentPointer = null;
        view.syncStream(tab);
        view.syncThrottling(tab);
        view.syncCursor();
      } else {
        holds.set(tab.id, next);
      }
      emit();
    };
  }
  function reportPointer(
    tab: BrowserTab,
    event: { x?: unknown; y?: unknown; type?: unknown } = {}
  ) {
    if (!tab.agentActive || tab.ownership === "user") return;
    const x = Number(event.x);
    const y = Number(event.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const type = isOneOf(POINTER_TYPES, event.type) ? event.type : POINTER_TYPE.move;
    tab.agentPointerSequence += 1;
    tab.agentPointer = { x, y, type, sequence: tab.agentPointerSequence };
    onPointerChange({ tab_ref: tab.id, pointer: { ...tab.agentPointer } });
    view.syncCursor();
  }
  return {
    useAt,
    noteUse,
    acquire,
    reportPointer,
    forget: (tabRef: string) => holds.delete(tabRef),
    clear: () => holds.clear()
  };
}

function usableFavicon(value: string): boolean {
  try {
    return value.length <= FAVICON_URL_LIMIT && isOneOf(FAVICON_PROTOCOLS, new URL(value).protocol);
  } catch {
    return false;
  }
}

function bindGuest(
  {
    profile,
    emit,
    syncThrottling,
    permissions,
    openTab,
    adoptTab,
    destroyed,
    blockedLoopbackPorts
  }: {
    profile: BrowserProfile;
    emit: () => void;
    syncThrottling: (tab: BrowserTab) => void;
    permissions: { pageChanged: (tab: BrowserTab, url: string) => void };
    openTab: (options: { url: string; openerTabId: string }) => Promise<unknown>;
    adoptTab: (options: {
      profile: BrowserProfile;
      select: boolean;
      openerTabId: string;
      adopted: WebContents;
    }) => void;
    destroyed: (tab: BrowserTab) => void;
    blockedLoopbackPorts?: () => ReadonlySet<number>;
  },
  tab: BrowserTab,
  contents: WebContents
) {
  tab.guest = contents;
  if (tab.cardShop !== null) handOver(contents);
  contents.setUserAgent?.(profile.session.getUserAgent());
  const revise = () => {
    tab.revision += 1;
    emit();
  };
  contents.on("page-title-updated", emit);
  contents.on("page-favicon-updated", (_event, favicons) => {
    tab.faviconUrl = favicons.find(usableFavicon) ?? null;
    emit();
  });
  contents.on("did-start-loading", () => {
    tab.loadError = null;
    emit();
  });
  contents.on("did-stop-loading", () => {
    tab.loadedOnce = true;
    syncThrottling(tab);
    revise();
  });
  contents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (isMainFrame === false || errorCode === -3) return;
    tab.loadError = errorDescription || `Error ${errorCode}`;
    revise();
  });
  contents.on("did-navigate", (_event, url) => {
    tab.loadError = null;
    if (!url.startsWith("file:")) tab.localRoot = null;
    syncThrottling(tab);
    permissions.pageChanged(tab, url);
    revise();
  });
  contents.on("will-frame-navigate", (event) => {
    if (event.url.startsWith("file:") && !mayLoadFile(tab, event.url)) event.preventDefault();
  });
  contents.on("did-navigate-in-page", revise);
  contents.on("render-process-gone", () => {
    tab.loadError = "Page stopped responding";
    revise();
  });
  const validateNavigation = (event: { preventDefault(): void }, target: string) => {
    try {
      tabUrl(tab, target, blockedLoopbackPorts?.() ?? null);
    } catch {
      event.preventDefault();
    }
  };
  contents.on("will-navigate", (event, target) => {
    validateNavigation(event, target);
    if (tab.localPdf && /^https?:/i.test(target))
      void openTab({ url: target, openerTabId: tab.id }).catch(() => undefined);
  });
  contents.on("will-redirect", validateNavigation);
  contents.once("destroyed", () => {
    if (tab.guest === contents) destroyed(tab);
  });
  contents.setWindowOpenHandler((details) => {
    try {
      normalizeBrowserUrl(details.url, null, blockedLoopbackPorts?.() ?? null);
    } catch {
      return { action: "deny" };
    }
    if (details.disposition === "other") return { action: "deny" };
    return {
      action: "allow",
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences: pagePreferences(profile, false) },
      createWindow: (options) => {
        const adopted = (options as { webContents?: WebContents }).webContents;
        if (!adopted) throw new Error("Chromium made no page for the new tab");
        adoptTab({
          profile,
          select: details.disposition !== "background-tab",
          openerTabId: tab.id,
          adopted
        });
        return adopted;
      }
    };
  });
  syncMenuShortcuts(tab);
  emit();
}

export type BrowserState = ReturnType<BrowserManager["state"]>;

type TabCommand = "back" | "forward" | "reload" | "stop";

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
  onTabClosed?: (tabRef: string) => void;
  siteGrants?: SiteGrants;
  choosePasskey?: PasskeyChooser;
  blockedLoopbackPorts?: () => ReadonlySet<number>;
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
      ...(this._options.blockedLoopbackPorts === undefined
        ? {}
        : { blockedLoopbackPorts: this._options.blockedLoopbackPorts }),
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
    url = BLANK_PAGE,
    select = true,
    session_ref,
    openerTabId,
    ownership,
    agentAction,
    signal
  }: {
    profile_ref?: unknown;
    url?: unknown;
    select?: boolean;
    session_ref?: unknown;
    openerTabId?: string;
    ownership?: "agent" | "user";
    agentAction?: string;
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
      ...(ownership === undefined ? {} : { ownership }),
      select
    });
    return this._loadNewTab(tab, url, signal, agentAction);
  }

  async openLocalPage(
    filePath: string,
    {
      sessionId,
      signal,
      agentAction
    }: { sessionId?: string | null; signal?: AbortSignal; agentAction?: string } = {}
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
    return this._loadNewTab(tab, page.url, signal, agentAction);
  }

  async _loadNewTab(
    tab: BrowserTab,
    url: unknown,
    signal?: AbortSignal,
    agentAction?: string
  ): Promise<ReturnType<typeof publicTab>> {
    const release =
      agentAction === undefined ? undefined : this._activity.acquire(tab, agentAction);
    try {
      await this._loadTab(tab, url, {
        ...(signal === undefined ? {} : { signal }),
        userAgent: this.ensureProfile(tab.profileId).session.getUserAgent(),
        localRoot: tab.localRoot
      });
    } catch (error) {
      release?.();
      this.closeTab(tab.id);
      throw error;
    }
    release?.();
    this._emit();
    return publicTab(tab);
  }

  _registerTab({
    profile,
    sessionId = null,
    select = true,
    openerTabId = null,
    ownership,
    localRoot = null,
    localPdf = false,
    adopted
  }: {
    profile: BrowserProfile;
    sessionId?: string | null;
    select?: boolean;
    openerTabId?: string | null;
    ownership?: "agent" | "user";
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
    if (ownership !== undefined) tab.ownership = ownership;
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
        destroyed: (target) => this._removeTab(target),
        ...(this._options.blockedLoopbackPorts === undefined
          ? {}
          : { blockedLoopbackPorts: this._options.blockedLoopbackPorts })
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
    if (!this._tabs.has(tab.id)) throw new Error(`Unknown browser tab reference: ${tabRef}`);
    tab.lastUsedAt = Date.now();
    if (tab.localPdf) throw new Error("This tab shows a local file and cannot navigate");
    navigationUrl(tab, url, this._options.blockedLoopbackPorts?.() ?? null);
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
      await loadUntilReady(this._liveGuest(tab), url, {
        ...options,
        blockedLoopbackPorts: this._options.blockedLoopbackPorts?.() ?? null
      });
    } finally {
      tab.loads -= 1;
    }
  }

  sweepResidency(): string[] {
    const shownIds = new Set<string>();
    const selected = this._activeTabs().find((tab) => tab.selected);
    if (selected) shownIds.add(selected.id);
    for (const [tabRef, placement] of this.view._placements) {
      if (placement.visible) shownIds.add(tabRef);
    }
    if (this.view._previewTab !== null) shownIds.add(this.view._previewTab);
    const ids = tabsToUnload(residentTabs([...this._tabs.values()], shownIds), Date.now());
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
      unmount: () => this._unmount(tab),
      load: (guest, url) =>
        loadUntilReady(guest, url, {
          localRoot: tab.localRoot,
          blockedLoopbackPorts: this._options.blockedLoopbackPorts?.() ?? null
        }),
      isAlive: () => this._tabs.has(tab.id)
    });
    return tab.waking;
  }

  async command(tabRef: string, action: unknown): Promise<ReturnType<typeof publicTab>> {
    const tab = this.requireTab(tabRef);
    await this.wake(tab.id);
    const contents = tab.guest;
    if (!contents || contents.isDestroyed()) throw new Error("Browser tab is not mounted");
    if (isTabCommand(action, "back") && contents.canGoBack()) contents.goBack();
    else if (isTabCommand(action, "forward") && contents.canGoForward()) contents.goForward();
    else if (isTabCommand(action, "reload")) contents.reload();
    else if (isTabCommand(action, "stop")) contents.stop();
    else if (!isTabCommand(action, "back") && !isTabCommand(action, "forward"))
      throw new Error("Invalid browser command");
    return publicTab(tab);
  }

  setOwnership(tabRef: string, ownership: unknown): ReturnType<typeof publicTab> {
    if (ownership !== "agent" && ownership !== "user") throw new Error("Invalid browser ownership");
    const tab = this.requireTab(tabRef);
    if (tab.ownership === ownership) return publicTab(tab);
    tab.ownership = ownership;
    syncMenuShortcuts(tab);
    if (ownership === "user") {
      tab.agentPointer = null;
      if (tab.agentActive && tab.loads > 0 && tab.guest && !tab.guest.isDestroyed())
        tab.guest.stop?.();
    }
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
    this._options.onTabClosed?.(tab.id);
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

  hasPendingPermissionRequests(): boolean {
    for (const tab of this._tabs.values()) {
      if (tab.permissionRequest !== null) return true;
    }
    return false;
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
