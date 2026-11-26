const { URL_PROTOCOL } = require("./http-values.cjs");

const LINK_OPEN_BEHAVIOR = Object.freeze({ system: "system", arden: "arden" });
/** @typedef {(typeof LINK_OPEN_BEHAVIOR)[keyof typeof LINK_OPEN_BEHAVIOR]} LinkOpenBehavior */
/** @typedef {{ createTab(options: { url: string, select: boolean }): Promise<unknown>, openLocalPage(filePath: string): Promise<unknown> }} LinkTabOpener */

/**
 * @param {unknown} value
 * @returns {LinkOpenBehavior}
 */
function normalizeLinkOpenBehavior(value) {
  return value === LINK_OPEN_BEHAVIOR.arden ? LINK_OPEN_BEHAVIOR.arden : LINK_OPEN_BEHAVIOR.system;
}

/** @param {unknown} value @returns {boolean} */
function isHttpLink(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === URL_PROTOCOL.http || url.protocol === URL_PROTOCOL.https;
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
  if (
    normalizeLinkOpenBehavior(behavior) === LINK_OPEN_BEHAVIOR.arden &&
    browserReady &&
    browserManager
  ) {
    try {
      await browserManager.createTab({ url, select: true });
      return "arden";
    } catch {}
  }
  await shell.openExternal(url);
  return "system";
}

module.exports = { isHttpLink, normalizeLinkOpenBehavior, routeHttpLink };
