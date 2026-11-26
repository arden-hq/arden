const { hostError } = require("./browser-tool-errors.cjs");
const { countOf } = require("./vendor/std.cjs");
const { downloadStartedNote } = require("./browser-downloads.cjs");
const { openForAgent } = require("./browser-tool-open.cjs");
const { DISPOSITION } = require("./browser-tool-operation.cjs");
const { requireSessionTab } = require("./browser-tool-session.cjs");

/** @param {Pick<import("./browser-tool-host.cjs").BrowserToolManager, "listTabs">} manager @param {string} sessionId */
function listTabsOutput(manager, sessionId) {
  const tabs = manager.listTabs(sessionId);
  const lines = tabs.map(
    (tab) => `${tab.selected ? "*" : "-"} ${tab.tab_ref} — ${tab.title} — ${tab.url}`
  );
  return {
    result: tabs.length === 0 ? "No browser tabs are open." : lines.join("\n"),
    preview: countOf(tabs.length, "browser tab"),
    data: { tabs }
  };
}

/**
 * @param {import("./browser-tool-host.cjs").BrowserToolManager} manager
 * @param {string} sessionId
 * @param {Extract<import("./browser-tool-operation.cjs").BrowserOperation, { type: "open" }>} operation
 * @param {AbortSignal | undefined} signal
 * @param {number} startedAt
 */
async function openTab(manager, sessionId, operation, signal, startedAt) {
  try {
    const tab = await openForAgent(manager, {
      sessionId,
      url: operation.url,
      profileRef: operation.profileRef,
      current:
        operation.disposition === DISPOSITION.current
          ? requireSessionTab(manager, sessionId, operation.tabRef)
          : null,
      signal
    });
    const download = manager.downloads?.startedSince(sessionId, startedAt);
    return {
      result: `Opened ${tab.url}\nTab: ${tab.tab_ref}\nTitle: ${tab.title}${download ? `\n${downloadStartedNote(download)}` : ""}`,
      preview: `Opened ${tab.title}`,
      data: download ? { tab, download } : { tab }
    };
  } catch (cause) {
    const download = manager.downloads?.startedSince(sessionId, startedAt);
    if (download) {
      return {
        result: downloadStartedNote(download),
        preview: `Downloading ${download.filename}`,
        data: { download }
      };
    }
    throw hostError(cause, "browser_navigation_failed", "Browser navigation failed", {
      retryable: true
    });
  }
}

/**
 * @param {{ manager: import("./browser-tool-host.cjs").BrowserToolManager, adapter: import("./browser-tool-host.cjs").BrowserToolAdapter }} host
 * @param {string} sessionId
 * @param {string} tabRef
 */
function closeTab({ manager, adapter }, sessionId, tabRef) {
  const tab = requireSessionTab(manager, sessionId, tabRef);
  const guest = tab.guest;
  const url = guest && !guest.isDestroyed() && tab.cardShop === null ? guest.getURL() : "";
  adapter.release(tab.id);
  manager.closeTab(tab.id);
  return {
    result: `Closed browser tab ${tab.id}.`,
    preview: "Closed tab",
    data: url ? { tab_ref: tab.id, tab: { url } } : { tab_ref: tab.id }
  };
}

module.exports = { closeTab, listTabsOutput, openTab };
