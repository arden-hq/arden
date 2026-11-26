const { rendererPathOf } = require("./renderer-protocol.cjs");

const APP_PAGES = ["index.html", "quick-capture.html", "hand-note.html", "notch.html"];
const VISUALIZATION_FRAME = "visualization-frame.html";

/** @typedef {import("electron").IpcMainInvokeEvent | import("electron").IpcMainEvent} IpcEvent */

/** @param {string | undefined} value */
function originOf(value) {
  if (value === undefined) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * @param {{ devServerUrl: string | undefined, getMainWindow: () => import("electron").BrowserWindow | null }} options
 */
function createRendererTrust({ devServerUrl, getMainWindow }) {
  const isDev = Boolean(devServerUrl);

  /** @param {string} frameUrl */
  function isTrustedRendererUrl(frameUrl) {
    if (isDev) return originOf(frameUrl) === originOf(devServerUrl);
    return APP_PAGES.includes(rendererPathOf(frameUrl) ?? "");
  }

  /** @param {string} url */
  function isVisualizationFrameUrl(url) {
    if (isDev) {
      return (
        originOf(url) === originOf(devServerUrl) &&
        new URL(url).pathname === `/${VISUALIZATION_FRAME}`
      );
    }
    return rendererPathOf(url) === VISUALIZATION_FRAME;
  }

  /** @param {Pick<IpcEvent, "senderFrame">} event */
  function isTrustedSender(event) {
    return isTrustedRendererUrl(event.senderFrame?.url ?? "");
  }

  /** @param {IpcEvent} event */
  function assertTrustedSender(event) {
    if (!isTrustedSender(event)) throw new Error("Untrusted IPC sender");
  }

  const ipcTrust = {
    app: assertTrustedSender,
    /** @param {IpcEvent} event */
    "main-window": (event) => {
      assertTrustedSender(event);
      if (
        event.sender !== getMainWindow()?.webContents ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        throw new Error("Terminal requires the main window");
      }
    }
  };

  return {
    assertTrustedSender,
    ipcTrust,
    isTrustedRendererUrl,
    isTrustedSender,
    isVisualizationFrameUrl
  };
}

module.exports = { createRendererTrust, originOf };
