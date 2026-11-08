const fs = require("node:fs/promises");
const path = require("node:path");
const { isHttpLink, normalizeLinkOpenBehavior, routeHttpLink } = require("./link-policy.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");

/** @param {string} url */
async function currentLink(url) {
  const { currentGmailUrl } = await import("@arden-hq/protocol/google");
  return currentGmailUrl(url);
}

const VIEWABLE_FILE = /\.(?:html?|pdf|png|jpe?g|gif|webp|avif|bmp|svg)$/i;

/**
 * @param {{
 *   shell: import("electron").Shell,
 *   browser: { manager(): import("./link-policy.cjs").LinkTabOpener | null, ready(): boolean },
 * }} options
 */
function createLinkRouter({ shell, browser }) {
  let openBehavior = "system";

  /** @param {string} url */
  async function open(url, behavior = openBehavior) {
    return routeHttpLink({
      url: await currentLink(url),
      behavior,
      shell,
      browserManager: browser.manager(),
      browserReady: browser.ready()
    });
  }

  /**
   * @param {unknown} filePath
   * @returns {Promise<"arden" | "system">}
   */
  async function openLocalPage(filePath) {
    if (
      typeof filePath !== "string" ||
      !path.isAbsolute(filePath) ||
      !VIEWABLE_FILE.test(filePath) ||
      !(await fs.stat(filePath)).isFile()
    ) {
      throw new TypeError("Local page must be an absolute path to an HTML, PDF or image file");
    }
    const manager = browser.manager();
    if (browser.ready() && manager) {
      try {
        await manager.openLocalPage(filePath);
        return "arden";
      } catch {}
    }
    const message = await shell.openPath(filePath);
    if (message) throw new Error(message);
    return "system";
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.links>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.links,
      {
        setOpenBehavior: (_event, behavior) => {
          openBehavior = normalizeLinkOpenBehavior(behavior);
          return openBehavior;
        },
        openLocalPage: (_event, filePath) => openLocalPage(filePath),
        openExternal: async (_event, url) => {
          if (!isHttpLink(url)) throw new TypeError("External link must use HTTP or HTTPS");
          await shell.openExternal(await currentLink(url));
          return true;
        }
      },
      trust
    );
  }

  return { open, registerIpc };
}

module.exports = { createLinkRouter };
