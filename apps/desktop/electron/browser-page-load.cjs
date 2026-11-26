const { normalizeBrowserUrl } = require("./browser-url-policy.cjs");

function navigationAbortError() {
  const error = new Error("Browser navigation was cancelled");
  error.name = "AbortError";
  return error;
}

/**
 * @param {import("electron").WebContents} contents
 * @param {unknown} url
 * @param {{ signal?: AbortSignal, userAgent?: string, localRoot?: string | null }} [options]
 */
async function loadUntilReady(contents, url, { signal, userAgent, localRoot = null } = {}) {
  const target = normalizeBrowserUrl(url, localRoot);
  if (signal?.aborted) throw navigationAbortError();

  await new Promise((/** @type {(value?: unknown) => void} */ resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      contents.removeListener("dom-ready", onReady);
      contents.removeListener("did-fail-load", onFailed);
      signal?.removeEventListener("abort", onAbort);
    };
    /** @param {(value?: unknown) => void} callback @param {unknown} [value] */
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const onReady = () => settle(resolve);
    /** @param {unknown} _event @param {number} errorCode @param {string} errorDescription @param {string} validatedUrl @param {boolean} isMainFrame */
    const onFailed = (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      if (isMainFrame === false) return;
      const detail = errorDescription || `Navigation failed (${errorCode ?? "unknown"})`;
      settle(reject, new Error(`${detail} loading '${validatedUrl || target}'`));
    };
    const onAbort = () => {
      contents.stop?.();
      settle(reject, navigationAbortError());
    };

    contents.once("dom-ready", onReady);
    contents.on("did-fail-load", onFailed);
    signal?.addEventListener("abort", onAbort, { once: true });

    let load;
    try {
      load = contents.loadURL(target, userAgent ? { userAgent } : undefined);
    } catch (error) {
      settle(reject, error);
      return;
    }
    Promise.resolve(load).then(
      () => settle(resolve),
      (error) => settle(reject, error)
    );
  });
}

module.exports = { loadUntilReady };
