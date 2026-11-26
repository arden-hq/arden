const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { TAB_OWNER } = require("./browser-tab-values.cjs");

/** @typedef {import("./browser-tab.cjs").BrowserTab} BrowserTab */
/** @typedef {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "requireTab" | "hasSessionTab" | "listTabs">} SessionTabs */

/** @typedef {{ guest: Pick<import("electron").WebContents, "getURL"> | null }} TabAddress */

/** @param {TabAddress} tab */
function tabOrigin(tab) {
  try {
    return new URL(tab.guest?.getURL() ?? "").origin;
  } catch {
    return "null";
  }
}

/**
 * @param {Pick<SessionTabs, "requireTab" | "hasSessionTab">} manager
 * @param {string} sessionId
 * @param {string} tabRef
 * @param {{ requireAgent?: boolean }} [options]
 */
function requireSessionTab(manager, sessionId, tabRef, { requireAgent = true } = {}) {
  /** @type {BrowserTab} */
  let tab;
  try {
    tab = manager.requireTab(tabRef);
  } catch (cause) {
    throw new BrowserToolHostError(
      "invalid_tab_ref",
      safeDetail(cause, "Browser tab is unavailable")
    );
  }
  if (!manager.hasSessionTab(sessionId, tabRef)) {
    throw new BrowserToolHostError(
      "invalid_tab_ref",
      "Browser tab does not belong to this Session"
    );
  }
  if (requireAgent && tab.ownership !== TAB_OWNER.agent) {
    throw new BrowserToolHostError("invalid_tab_ref", "Browser control belongs to the user");
  }
  return tab;
}

/** @param {Pick<SessionTabs, "listTabs">} manager @param {string} sessionId @param {string} tabId */
function shownTab(manager, sessionId, tabId) {
  return manager.listTabs(sessionId).find((item) => item.tab_ref === tabId);
}

/**
 * @param {BrowserTab} tab
 * @param {{ profileRef: string, origin: string }} operation
 * @param {string} message
 */
function requireGrant(tab, operation, message) {
  if (tab.profileId !== operation.profileRef || tabOrigin(tab) !== operation.origin)
    throw new BrowserToolHostError("browser_grant_mismatch", message);
}

/** @param {BrowserTab} tab @param {{ expectedRevision: number }} operation @param {string} message */
function requireRevision(tab, operation, message) {
  if (tab.revision !== operation.expectedRevision)
    throw new BrowserToolHostError("stale_browser_snapshot", message, { retryable: true });
}

module.exports = { requireGrant, requireRevision, requireSessionTab, shownTab, tabOrigin };
