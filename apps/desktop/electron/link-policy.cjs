/** @typedef {"system" | "arden"} LinkOpenBehavior */
/** @typedef {{ createTab(options: { url: string, select: boolean }): Promise<unknown>, openLocalPage(filePath: string): Promise<unknown> }} LinkTabOpener */

/**
 * @param {unknown} value
 * @returns {LinkOpenBehavior}
 */
function normalizeLinkOpenBehavior(value) {
  return value === "arden" ? "arden" : "system";
}

/** @param {unknown} value @returns {boolean} */
function isHttpLink(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   url: string,
 *   behavior: unknown,
 *   shell: Pick<import("electron").Shell, "openExternal">,
 *   browserManager: LinkTabOpener | null | undefined,
 *   browserReady: boolean,
 * }} options
 */
async function routeHttpLink({ url, behavior, shell, browserManager, browserReady }) {
  if (!isHttpLink(url)) return "ignored";
  if (normalizeLinkOpenBehavior(behavior) === "arden" && browserReady && browserManager) {
    try {
      await browserManager.createTab({ url, select: true });
      return "arden";
    } catch {}
  }
  await shell.openExternal(url);
  return "system";
}

module.exports = { isHttpLink, normalizeLinkOpenBehavior, routeHttpLink };
