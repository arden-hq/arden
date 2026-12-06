const { ACTION } = require("./browser-tool-act-request.cjs");
const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { SETTLE_MODE, record } = require("./browser-tool-fields.cjs");
const { requireSessionTab } = require("./browser-tool-session.cjs");
const { fieldOf } = require("./unknown.cjs");

const DOM_READY_TIMEOUT_MS = 5_000;
const LOAD_GRACE_MS = 150;
const FLUSH_FRAME_TIMEOUT_MS = 100;
const AUTO_PROBE_CAP_MS = 250;
const IN_PAGE_NAV_CAP_MS = 150;
const QUIET_WINDOW_MS = 50;
const STEP_NAV_PROBE_MS = 40;

const FLUSH_FRAME_SCRIPT = `new Promise((resolve) => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve(true));
  else setTimeout(() => resolve(true), 0);
})`;

/** @param {number} capMs @param {boolean} requireTwoFrames */
function mutationProbeScript(capMs, requireTwoFrames) {
  return `new Promise((resolve) => {
    let done = false;
    let quiet = null;
    let observer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(cap);
      if (quiet !== null) clearTimeout(quiet);
      if (observer) observer.disconnect();
      resolve("settled");
    };
    const cap = setTimeout(finish, ${capMs});
    const bump = () => {
      if (quiet !== null) clearTimeout(quiet);
      quiet = setTimeout(finish, ${QUIET_WINDOW_MS});
    };
    try {
      if (typeof MutationObserver === "function" && document.documentElement) {
        observer = new MutationObserver(bump);
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        });
      }
    } catch {}
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (cb) => setTimeout(cb, 0);
    if (${requireTwoFrames ? "true" : "false"}) {
      raf(() => {
        raf(() => {
          if (quiet === null) finish();
        });
      });
    } else {
      bump();
    }
  })`;
}

/** @returns {Error} */
function makeAbortError() {
  const error = new Error("Browser request was cancelled");
  error.name = "AbortError";
  return error;
}

/**
 * @typedef {import("electron").WebContents | {
 *   isDestroyed?: () => boolean,
 *   isLoading?: () => boolean,
 *   getURL?: () => string,
 *   on?: (event: string, listener: (...args: any[]) => void) => unknown,
 *   off?: (event: string, listener: (...args: any[]) => void) => unknown,
 *   removeListener?: (event: string, listener: (...args: any[]) => void) => unknown,
 *   executeJavaScript?: (code: string) => Promise<unknown>,
 * }} SettleGuest
 */

/** @param {SettleGuest | null | undefined} guest @param {string} event @param {(...args: any[]) => void} listener */
function addGuestListener(guest, event, listener) {
  if (!guest || typeof guest.on !== "function") return false;
  /** @type {(event: string, listener: (...args: any[]) => void) => unknown} */ (guest.on).call(
    guest,
    event,
    listener
  );
  return true;
}

/** @param {SettleGuest | null | undefined} guest @param {string} event @param {(...args: any[]) => void} listener */
function removeGuestListener(guest, event, listener) {
  if (!guest) return;
  if (typeof guest.removeListener === "function") {
    /** @type {(event: string, listener: (...args: any[]) => void) => unknown} */ (
      guest.removeListener
    ).call(guest, event, listener);
  } else if (typeof guest.off === "function") {
    /** @type {(event: string, listener: (...args: any[]) => void) => unknown} */ (guest.off).call(
      guest,
      event,
      listener
    );
  }
}

/** @param {SettleGuest | null | undefined} guest */
function isLiveGuest(guest) {
  return Boolean(guest && !guest.isDestroyed?.());
}

/**
 * @param {SettleGuest | null | undefined} guest
 */
function watchNavigation(guest) {
  let navStarted = false;
  let loadingStarted = false;
  let inPageNav = false;
  let domReady = false;
  let stoppedLoading = false;
  let disposed = false;
  /** @type {Set<() => void>} */
  const navWaiters = new Set();
  /** @type {Set<() => void>} */
  const inPageWaiters = new Set();

  const notifyNav = () => {
    for (const waiter of navWaiters) waiter();
    navWaiters.clear();
  };

  const notifyInPage = () => {
    for (const waiter of inPageWaiters) waiter();
    inPageWaiters.clear();
  };

  /** @param {any} details @param {unknown} _url @param {unknown} legacyInPlace @param {unknown} legacyMainFrame */
  const onStartNavigation = (details, _url, legacyInPlace, legacyMainFrame) => {
    const isSameDoc =
      typeof details?.isSameDocument === "boolean"
        ? details.isSameDocument
        : Boolean(legacyInPlace);
    const isMain =
      typeof details?.isMainFrame === "boolean" ? details.isMainFrame : legacyMainFrame !== false;
    if (isMain && !isSameDoc) {
      navStarted = true;
      domReady = false;
      stoppedLoading = false;
      notifyNav();
    }
  };

  const onStartLoading = () => {
    loadingStarted = true;
    domReady = false;
    stoppedLoading = false;
    notifyNav();
  };

  const onInPageNav = () => {
    inPageNav = true;
    notifyInPage();
  };

  const onDomReady = () => {
    domReady = true;
  };

  const onStopLoading = () => {
    stoppedLoading = true;
  };

  const attached = isLiveGuest(guest) && typeof guest?.on === "function";
  if (attached) {
    addGuestListener(guest, "did-start-navigation", onStartNavigation);
    addGuestListener(guest, "did-start-loading", onStartLoading);
    addGuestListener(guest, "did-navigate-in-page", onInPageNav);
    addGuestListener(guest, "dom-ready", onDomReady);
    addGuestListener(guest, "did-stop-loading", onStopLoading);
  }

  return {
    hasNavStarted: () => navStarted,
    hasLoadingStarted: () => loadingStarted,
    hasInPageNav: () => inPageNav,
    hasDomReady: () => domReady,
    hasStoppedLoading: () => stoppedLoading,
    /** @param {() => void} callback */
    onNavStart: (callback) => {
      if (navStarted || loadingStarted) {
        callback();
        return () => {};
      }
      navWaiters.add(callback);
      return () => navWaiters.delete(callback);
    },
    /** @param {() => void} callback */
    onInPageNav: (callback) => {
      if (inPageNav) {
        callback();
        return () => {};
      }
      inPageWaiters.add(callback);
      return () => inPageWaiters.delete(callback);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      navWaiters.clear();
      inPageWaiters.clear();
      if (!attached) return;
      removeGuestListener(guest, "did-start-navigation", onStartNavigation);
      removeGuestListener(guest, "did-start-loading", onStartLoading);
      removeGuestListener(guest, "did-navigate-in-page", onInPageNav);
      removeGuestListener(guest, "dom-ready", onDomReady);
      removeGuestListener(guest, "did-stop-loading", onStopLoading);
    }
  };
}

/**
 * @param {SettleGuest | null | undefined} guest
 * @param {string} code
 * @param {number} timeoutMs
 * @param {AbortSignal | undefined} signal
 */
async function evalScript(guest, code, timeoutMs, signal) {
  if (signal?.aborted) throw makeAbortError();
  if (!isLiveGuest(guest) || typeof guest?.executeJavaScript !== "function") return undefined;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {() => void} */
  let onAbort = () => {};
  const abortPromise = new Promise((_resolve, reject) => {
    onAbort = () => reject(makeAbortError());
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      Promise.resolve(guest.executeJavaScript(code)).catch(() => undefined),
      timeoutPromise,
      abortPromise
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * @param {SettleGuest | null | undefined} guest
 * @param {number} timeoutMs
 * @param {AbortSignal | undefined} signal
 */
async function waitForStopLoadingOrFrame(guest, timeoutMs, signal) {
  if (signal?.aborted) throw makeAbortError();
  if (!isLiveGuest(guest)) return;
  if (guest?.isLoading?.() && typeof guest.on === "function") {
    await new Promise((resolve, reject) => {
      let finished = false;
      const cleanup = () => {
        clearTimeout(timer);
        removeGuestListener(guest, "did-stop-loading", onDone);
        removeGuestListener(guest, "destroyed", onDone);
        signal?.removeEventListener("abort", onAbort);
      };
      const onDone = () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(undefined);
      };
      const onAbort = () => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(makeAbortError());
      };
      const timer = setTimeout(onDone, timeoutMs);
      timer.unref?.();
      addGuestListener(guest, "did-stop-loading", onDone);
      addGuestListener(guest, "destroyed", onDone);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    return;
  }
  await evalScript(guest, FLUSH_FRAME_SCRIPT, timeoutMs, signal);
}

/**
 * @param {SettleGuest | null | undefined} guest
 * @param {ReturnType<typeof watchNavigation> | null | undefined} watcher
 * @param {AbortSignal | undefined} signal
 */
async function waitForDomReady(guest, watcher, signal) {
  if (signal?.aborted) throw makeAbortError();
  if (!isLiveGuest(guest)) return;
  const alreadyReady = watcher?.hasDomReady() || watcher?.hasStoppedLoading();
  const needsWait =
    !alreadyReady &&
    typeof guest?.on === "function" &&
    (Boolean(guest.isLoading?.()) || watcher?.hasNavStarted() || watcher?.hasLoadingStarted());
  if (needsWait) {
    await new Promise((resolve, reject) => {
      let finished = false;
      const cleanup = () => {
        clearTimeout(timer);
        removeGuestListener(guest, "dom-ready", onDone);
        removeGuestListener(guest, "did-stop-loading", onDone);
        removeGuestListener(guest, "did-fail-load", onFailLoad);
        removeGuestListener(guest, "destroyed", onDone);
        signal?.removeEventListener("abort", onAbort);
      };
      const onDone = () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(undefined);
      };
      /** @param {unknown} _event @param {number} _code @param {string} _desc @param {string} _url @param {boolean} isMainFrame */
      const onFailLoad = (_event, _code, _desc, _url, isMainFrame) => {
        if (isMainFrame === false) return;
        onDone();
      };
      const onAbort = () => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(makeAbortError());
      };
      const timer = setTimeout(onDone, DOM_READY_TIMEOUT_MS);
      timer.unref?.();
      addGuestListener(guest, "dom-ready", onDone);
      addGuestListener(guest, "did-stop-loading", onDone);
      addGuestListener(guest, "did-fail-load", onFailLoad);
      addGuestListener(guest, "destroyed", onDone);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  await waitForStopLoadingOrFrame(guest, LOAD_GRACE_MS, signal);
}

/**
 * @param {SettleGuest | null | undefined} guest
 * @param {{
 *   settle: "none" | "load" | "auto",
 *   isMutation: boolean,
 *   watcher?: ReturnType<typeof watchNavigation> | null,
 *   signal?: AbortSignal,
 * }} options
 */
async function settlePage(guest, { settle, isMutation, watcher = null, signal }) {
  if (signal?.aborted) throw makeAbortError();
  if (!isLiveGuest(guest)) return;
  if (settle === SETTLE_MODE.none) {
    if (isMutation) await evalScript(guest, FLUSH_FRAME_SCRIPT, FLUSH_FRAME_TIMEOUT_MS, signal);
    return;
  }
  if (settle === SETTLE_MODE.load) {
    if (guest?.isLoading?.()) await waitForDomReady(guest, watcher, signal);
    return;
  }
  if (watcher?.hasNavStarted() || watcher?.hasLoadingStarted() || guest?.isLoading?.()) {
    await waitForDomReady(guest, watcher, signal);
    return;
  }
  if (watcher?.hasInPageNav()) {
    await evalScript(
      guest,
      mutationProbeScript(IN_PAGE_NAV_CAP_MS, false),
      IN_PAGE_NAV_CAP_MS + 50,
      signal
    );
    return;
  }
  /** @type {() => void} */
  let unsubNav = () => {};
  const navRace = watcher
    ? new Promise((resolve) => {
        unsubNav = watcher.onNavStart(() => resolve("nav"));
      })
    : new Promise(() => {});
  let outcome;
  try {
    outcome = await Promise.race([
      navRace,
      evalScript(
        guest,
        mutationProbeScript(AUTO_PROBE_CAP_MS, true),
        AUTO_PROBE_CAP_MS + 50,
        signal
      )
    ]);
  } finally {
    unsubNav();
  }
  if (
    outcome === "nav" ||
    watcher?.hasNavStarted() ||
    watcher?.hasLoadingStarted() ||
    guest?.isLoading?.()
  ) {
    await waitForDomReady(guest, watcher, signal);
  }
}

/**
 * @param {SettleGuest | null | undefined} guest
 * @param {ReturnType<typeof watchNavigation> | null | undefined} watcher
 * @param {AbortSignal | undefined} signal
 * @param {number} [timeoutMs]
 */
async function probeStepNavigation(guest, watcher, signal, timeoutMs = STEP_NAV_PROBE_MS) {
  if (signal?.aborted) throw makeAbortError();
  if (!isLiveGuest(guest)) return;
  if (
    watcher?.hasNavStarted() ||
    watcher?.hasLoadingStarted() ||
    watcher?.hasInPageNav() ||
    guest?.isLoading?.()
  ) {
    return;
  }
  const initialUrl = typeof guest?.getURL === "function" ? guest.getURL() : "";
  await new Promise((resolve, reject) => {
    let finished = false;
    /** @type {() => void} */
    let unsubNav = () => {};
    /** @type {() => void} */
    let unsubInPage = () => {};
    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(poll);
      unsubNav();
      unsubInPage();
      removeGuestListener(guest, "destroyed", onDone);
      signal?.removeEventListener("abort", onAbort);
    };
    const onDone = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(undefined);
    };
    const onAbort = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(makeAbortError());
    };
    const timer = setTimeout(onDone, timeoutMs);
    timer.unref?.();
    const poll = setInterval(() => {
      if (
        !isLiveGuest(guest) ||
        guest?.isLoading?.() ||
        (typeof guest?.getURL === "function" && guest.getURL() !== initialUrl)
      ) {
        onDone();
      }
    }, 10);
    poll.unref?.();
    unsubNav = watcher ? watcher.onNavStart(onDone) : () => {};
    unsubInPage = watcher ? watcher.onInPageNav(onDone) : () => {};
    addGuestListener(guest, "destroyed", onDone);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** @param {{ action: string, value?: string }} step */
function actionMayNavigate(step) {
  if (
    step.action === ACTION.click ||
    step.action === ACTION.dblclick ||
    step.action === ACTION.check ||
    step.action === ACTION.uncheck ||
    step.action === ACTION.select
  ) {
    return true;
  }
  return (
    step.action === ACTION.press &&
    typeof step.value === "string" &&
    /(?:^|\+)enter$/iu.test(step.value.trim())
  );
}

/** @param {unknown} snapshotData */
function snapshotTextFrom(snapshotData) {
  const outer = record(snapshotData);
  const page = outer && "untrusted_content" in outer ? record(outer.data) : outer;
  if (typeof page?.snapshot === "string") return page.snapshot;
  if (typeof page?.content === "string") return page.content;
  return typeof snapshotData === "string" ? snapshotData : undefined;
}

/**
 * @template {{ result: string, preview: string, data: Record<string, unknown>, observation?: { tabRef: string, revision: number, targets: Record<string, string> } }} TSnap
 * @param {{
 *   manager: Pick<import("./browser-tool-host.cjs").BrowserToolManager, "requireTab" | "hasSessionTab" | "listTabs">,
 *   takeSnapshot: (sessionId: string, operation: { type: "snapshot", tabRef: string, mode: "interactive" | "text", scope?: string, depth?: number, maxChars: number }, signal?: AbortSignal) => Promise<TSnap>
 * }} deps
 */
function createAfterSnapshotAttacher({ manager, takeSnapshot }) {
  /**
   * @template {{ result: string, preview: string, data?: Record<string, unknown> }} T
   * @param {string} sessionId
   * @param {string} tabRef
   * @param {T} baseOutput
   * @param {import("./browser-tool-fields.cjs").AfterSnapshot} after
   * @param {{
   *   settle: "none" | "load" | "auto",
   *   isMutation: boolean,
   *   watcher?: ReturnType<typeof watchNavigation> | null,
   *   signal?: AbortSignal,
   * }} options
   */
  return async function attachAfterSnapshot(
    sessionId,
    tabRef,
    baseOutput,
    after,
    { settle, isMutation, watcher = null, signal }
  ) {
    try {
      const tab = requireSessionTab(manager, sessionId, tabRef);
      await settlePage(tab.guest, { settle, isMutation, watcher, signal });
      if (signal?.aborted) throw makeAbortError();
      tab.agentAction = "Reading page";
      /** @param {string | undefined} scope */
      const captureOnce = (scope) =>
        takeSnapshot(
          sessionId,
          {
            type: "snapshot",
            tabRef: tab.id,
            mode: after.mode,
            ...(scope === undefined ? {} : { scope }),
            ...(after.depth === undefined ? {} : { depth: after.depth }),
            maxChars: after.maxChars
          },
          signal
        );
      /** @param {string | undefined} scope */
      const captureWithStaleRetry = async (scope) => {
        try {
          return await captureOnce(scope);
        } catch (cause) {
          if (
            !(cause instanceof BrowserToolHostError) ||
            cause.code !== "stale_browser_snapshot" ||
            signal?.aborted
          ) {
            throw cause;
          }
          await settlePage(tab.guest, {
            settle: SETTLE_MODE.load,
            isMutation: false,
            watcher: null,
            signal
          });
          return captureOnce(scope);
        }
      };
      const currentUrl = tab.guest && !tab.guest.isDestroyed() ? tab.guest.getURL() : "";
      const urlChanged = after.previousUrl !== undefined && currentUrl !== after.previousUrl;
      /** @type {TSnap} */
      let snap;
      if (after.scope !== undefined && after.fallbackUnscoped === true) {
        if (urlChanged) {
          snap = await captureWithStaleRetry(undefined);
        } else {
          try {
            snap = await captureWithStaleRetry(after.scope);
          } catch (cause) {
            if (signal?.aborted) throw cause;
            snap = await captureWithStaleRetry(undefined);
          }
          const postTab = record(snap.data.tab);
          const postUrl = typeof postTab?.url === "string" ? postTab.url : currentUrl;
          const emptyScoped = snapshotTextFrom(snap.data.snapshot) === "";
          if ((after.previousUrl !== undefined && postUrl !== after.previousUrl) || emptyScoped) {
            const scopedSnap = snap;
            snap = await captureWithStaleRetry(undefined).catch((cause) => {
              if (signal?.aborted) throw cause;
              return scopedSnap;
            });
          }
        }
      } else {
        snap = await captureWithStaleRetry(after.scope);
      }
      return {
        ...baseOutput,
        ...(snap.observation === undefined ? {} : { observation: snap.observation }),
        data: {
          ...baseOutput.data,
          after_page: { result: snap.result, data: snap.data }
        }
      };
    } catch (cause) {
      if (signal?.aborted || fieldOf(cause, "name") === "AbortError") {
        if (isMutation) {
          return {
            ...baseOutput,
            data: {
              ...baseOutput.data,
              page_error: safeDetail(cause, "After-action snapshot was cancelled")
            }
          };
        }
        throw new BrowserToolHostError("browser_cancelled", "Browser request was cancelled", {
          retryable: true
        });
      }
      return {
        ...baseOutput,
        data: {
          ...baseOutput.data,
          page_error: safeDetail(cause, "Browser snapshot failed")
        }
      };
    }
  };
}

module.exports = {
  actionMayNavigate,
  createAfterSnapshotAttacher,
  makeAbortError,
  probeStepNavigation,
  settlePage,
  watchNavigation
};
