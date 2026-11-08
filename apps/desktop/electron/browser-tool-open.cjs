const { htmlPagePath } = require("./browser-url-policy.cjs");

/**
 * @typedef {Pick<InstanceType<typeof import("./browser-manager.cjs").BrowserManager>,
 *   "navigate" | "selectTab" | "createTab" | "openLocalPage">} OpenManager
 */

/**
 * @param {OpenManager} manager
 * @param {{ sessionId: string, url: string, profileRef: string, current: { id: string } | null, signal?: AbortSignal }} open
 */
async function openForAgent(manager, { sessionId, url, profileRef, current, signal }) {
  if (current) {
    const tab = await manager.navigate(current.id, url, { signal });
    manager.selectTab(current.id);
    return tab;
  }
  if (/^file:/i.test(url)) {
    return manager.openLocalPage(htmlPagePath(url), { sessionId, signal });
  }
  return manager.createTab({
    profile_ref: profileRef,
    session_ref: sessionId,
    url,
    select: true,
    signal
  });
}

module.exports = { openForAgent };
