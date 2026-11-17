const { hostError } = require("./browser-tool-errors.cjs");

const RESIDENCY_LIMITS = Object.freeze({
  maxIdleLive: 8,
  idleMs: 10 * 60_000,
  capGraceMs: 30_000
});

/**
 * @typedef {{
 *   id: string,
 *   live: boolean,
 *   lastUsedAt: number,
 *   shown: boolean,
 *   toolCall: boolean,
 *   userControl: boolean,
 *   media: boolean,
 *   linked: boolean,
 * }} ResidentTab
 */

/** @param {ResidentTab} tab */
function isProtected(tab) {
  return tab.shown || tab.toolCall || tab.userControl || tab.media || tab.linked;
}

/**
 * @param {readonly ResidentTab[]} tabs
 * @param {number} now
 * @param {{ maxIdleLive: number, idleMs: number, capGraceMs: number }} [limits]
 * @returns {string[]}
 */
function tabsToUnload(tabs, now, limits = RESIDENCY_LIMITS) {
  const idle = tabs
    .filter((tab) => tab.live && !isProtected(tab))
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  const expired = idle.filter((tab) => now - tab.lastUsedAt >= limits.idleMs);
  const remaining = idle.filter((tab) => now - tab.lastUsedAt < limits.idleMs);
  const excess = remaining
    .slice(0, Math.max(0, remaining.length - limits.maxIdleLive))
    .filter((tab) => now - tab.lastUsedAt >= limits.capGraceMs);
  return [...expired, ...excess].map((tab) => tab.id);
}

/**
 * @typedef {{ url: string, title: string, entries: import("electron").NavigationEntry[], index: number }} SleepingPage
 */

/** @typedef {import("./browser-manager.cjs").BrowserTab} BrowserTab */

/**
 * @param {readonly BrowserTab[]} tabs @param {BrowserTab | null} shown
 * @returns {ResidentTab[]}
 */
function residentTabs(tabs, shown) {
  /** @param {BrowserTab} tab */
  const liveGuest = (tab) =>
    tab.sleeping === null && tab.guest !== null && !tab.guest.isDestroyed() ? tab.guest : null;
  const linked = tabs.filter((tab) => tab.openerTabId !== null && liveGuest(tab)?.opener);
  const openers = new Set(linked.map((tab) => tab.openerTabId));
  return tabs.map((tab) => {
    const guest = liveGuest(tab);
    return {
      id: tab.id,
      live: guest !== null,
      lastUsedAt: tab.lastUsedAt,
      shown: tab === shown,
      toolCall: tab.agentActive || tab.loads > 0 || tab.waking !== null,
      userControl: tab.ownership === "user",
      media: guest !== null && guest.isCurrentlyAudible(),
      linked: linked.includes(tab) || openers.has(tab.id)
    };
  });
}

/**
 * A history entry without the page state Chromium keeps for it (form values, scroll).
 * @param {import("electron").NavigationEntry} entry
 * @returns {import("electron").NavigationEntry}
 */
function withoutPageState(entry) {
  const { pageState: _pageState, ...kept } = entry;
  return kept;
}

/**
 * @param {BrowserTab} tab
 * @returns {import("electron").WebContents | undefined} the page let go, or undefined when there is none or it cannot be kept
 */
function sleepTab(tab) {
  const guest = tab.guest;
  if (!guest || guest.isDestroyed()) return undefined;
  try {
    const history = guest.navigationHistory;
    // A tab a card was typed in keeps no form values while it sleeps: waking would type them back.
    const entries = history
      .getAllEntries()
      .map((entry) => (tab.cardTyped ? withoutPageState(entry) : entry));
    tab.sleeping = {
      url: guest.getURL() || "about:blank",
      title: guest.getTitle() || "New tab",
      entries,
      index: Math.min(Math.max(0, history.getActiveIndex()), Math.max(0, entries.length - 1))
    };
  } catch {
    return undefined;
  }
  tab.guest = null;
  tab.revision += 1;
  return guest;
}

/**
 * @param {BrowserTab} tab
 * @param {{ emit: () => void, mount: () => import("electron").WebContents, load: (guest: import("electron").WebContents, url: string) => Promise<void> }} host
 * @returns {Promise<void>}
 */
async function wakeTab(tab, { emit, mount, load }) {
  const page = tab.sleeping;
  if (!page) return;
  tab.sleeping = null;
  emit();
  await Promise.resolve();
  try {
    const guest = mount();
    await restorePage(guest, page, (url) => load(guest, url)).catch(() => undefined);
  } catch (error) {
    tab.sleeping = page;
    throw error;
  } finally {
    tab.waking = null;
    tab.lastUsedAt = Date.now();
    emit();
  }
}

/**
 * @param {import("electron").WebContents} guest
 * @param {SleepingPage} page
 * @param {(url: string) => Promise<void>} load
 */
async function restorePage(guest, page, load) {
  if (page.entries.length > 0) {
    try {
      await guest.navigationHistory.restore({ entries: page.entries, index: page.index });
      return;
    } catch {}
  }
  await load(page.url);
}

const NO_WAKE = new Set(["close", "open"]);

/**
 * @param {{ wake(tabRef: string, sessionRef?: string): Promise<void> | undefined }} manager
 * @param {string} sessionId
 * @param {{ type: string, tabRef?: string }} operation
 */
function wakeForTool(manager, sessionId, operation) {
  if (operation.tabRef === undefined || NO_WAKE.has(operation.type)) return undefined;
  return manager.wake(operation.tabRef, sessionId)?.catch((cause) => {
    throw hostError(cause, "browser_unavailable", "The sleeping tab could not be opened again", {
      retryable: true
    });
  });
}

module.exports = { residentTabs, sleepTab, tabsToUnload, wakeForTool, wakeTab };
