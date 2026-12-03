const { permissionView } = require("./browser-permissions.ts");
const { BLANK_PAGE, pageLabel } = require("./browser-url-policy.cjs");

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
 *   surface: Pick<import("./browser-views.cjs").BrowserSurface, "place" | "park" | "destroy"> | null,
 *   selected: boolean,
 *   ownership: "agent" | "user",
 *   revision: number,
 *   openerTabId: string | null,
 *   faviconUrl: string | null,
 *   agentActive: boolean,
 *   agentAction: string | null,
 *   agentActivitySequence: number,
 *   agentActivityAt: number,
 *   agentReleasedAt: number,
 *   agentPointer: AgentPointer | null,
 *   agentPointerSequence: number,
 *   viewScale: number,
 *   loadedOnce: boolean,
 *   localRoot: string | null,
 *   localPdf: boolean,
 *   sleeping: import("./browser-residency.ts").SleepingPage | null,
 *   waking: Promise<void> | null,
 *   lastUsedAt: number,
 *   loads: number,
 *   loadError: string | null,
 *   permissionRequest: import("./browser-permissions.ts").PermissionRequest | null,
 *   onceGrant: import("./browser-permissions.ts").PermissionTab["onceGrant"],
 *   cardShop: string | null,
 * }} BrowserTab
 */
/** @typedef {ReturnType<typeof publicTab>} PublicTab */

const POINTER_TYPE = Object.freeze({
  move: "move",
  press: "press",
  release: "release",
  scroll: "scroll"
});
const POINTER_TYPES = new Set(Object.values(POINTER_TYPE));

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
    plugins,
    backgroundThrottling: false,
    focusOnNavigation: false
  };
}

/** @param {BrowserTab} tab */
function agentOwnsKeyboard(tab) {
  return tab.agentActive && tab.ownership === "agent";
}

/** @param {BrowserTab} tab */
function syncMenuShortcuts(tab) {
  const contents = tab.guest;
  if (contents && !contents.isDestroyed()) contents.setIgnoreMenuShortcuts(agentOwnsKeyboard(tab));
}

/** @param {BrowserTab} tab */
function publicTab(tab) {
  const contents = tab.guest;
  const live = contents && !contents.isDestroyed();
  const sleeping = tab.sleeping;
  const page = sleeping ?? (live ? pageLabel(contents) : { url: BLANK_PAGE, title: "New tab" });
  return {
    tab_ref: tab.id,
    profile_ref: tab.profileId,
    title: page.title,
    url: page.url,
    loading: !sleeping && (!live || contents.isLoading()),
    sleeping: sleeping !== null,
    load_error: tab.loadError,
    can_go_back:
      !sleeping && live
        ? Boolean(contents.navigationHistory?.canGoBack?.() ?? contents.canGoBack?.())
        : false,
    can_go_forward:
      !sleeping && live
        ? Boolean(contents.navigationHistory?.canGoForward?.() ?? contents.canGoForward?.())
        : false,
    favicon_url: tab.faviconUrl,
    selected: tab.selected,
    ownership: tab.ownership,
    revision: tab.revision,
    session_ref: tab.sessionId,
    agent_active: tab.agentActive,
    agent_action: tab.agentAction,
    agent_activity_sequence: tab.agentActivitySequence,
    agent_activity_at: tab.agentActivityAt,
    agent_released_at: tab.agentReleasedAt,
    agent_pointer: tab.agentPointer ? { ...tab.agentPointer } : null,
    permission_request: permissionView(tab.permissionRequest)
  };
}

/**
 * @param {{ id: string, profileId: string, sessionId: string | null, openerTabId: string | null, opener: BrowserTab | undefined, activeScope: BrowserTab["directScope"], localRoot: string | null, localPdf: boolean }} input
 * @returns {BrowserTab}
 */
function newTabRecord({
  id,
  profileId,
  sessionId,
  openerTabId,
  opener,
  activeScope,
  localRoot,
  localPdf
}) {
  return {
    id,
    profileId,
    sessionId: opener === undefined ? sessionId : opener.sessionId,
    lastAgentSessionId: null,
    directScope: opener?.directScope ?? activeScope,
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
    agentReleasedAt: 0,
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
    loadError: null,
    permissionRequest: null,
    onceGrant: null,
    cardShop: opener?.cardShop ?? null
  };
}

module.exports = {
  POINTER_TYPE,
  POINTER_TYPES,
  agentOwnsKeyboard,
  newTabRecord,
  pagePreferences,
  publicTab,
  syncMenuShortcuts
};
