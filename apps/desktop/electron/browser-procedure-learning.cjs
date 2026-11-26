const { DISPOSITION, OPERATION_TYPE } = require("./browser-tool-operation.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");

const PAGE_STATE = Object.freeze({ safe: "safe", sensitive: "sensitive", unknown: "unknown" });
/** @typedef {(typeof PAGE_STATE)[keyof typeof PAGE_STATE]} PageState */
const PROMISE_SETTLED_STATUS = Object.freeze({ fulfilled: "fulfilled" });
const CAPTURED_OPERATIONS = new Set([
  OPERATION_TYPE.open,
  OPERATION_TYPE.snapshot,
  OPERATION_TYPE.act,
  OPERATION_TYPE.wait
]);

const WORLD = 7_312;
const INSPECT = `(() => {
  const credentials = new Set(["current-password", "new-password", "one-time-code"]);
  const safe = root => {
    for (const element of root.querySelectorAll("*")) {
      if (element.localName === "input" && element.type === "password") return false;
      const tokens = (element.getAttribute("autocomplete") || "").toLowerCase().split(/\\s+/);
      if (tokens.some(token => credentials.has(token) || token.startsWith("cc-"))) return false;
      if (element.shadowRoot && !safe(element.shadowRoot)) return false;
    }
    return true;
  };
  try { return safe(document); } catch { return null; }
})()`;

/**
 *  @param {import("electron").WebContents} guest
 * @returns {Promise<PageState>}
 */
const inspectFrames = async (guest) => {
  const settled = await Promise.allSettled(
    guest.mainFrame.framesInSubtree.map((frame) =>
      frame === guest.mainFrame
        ? guest.executeJavaScriptInIsolatedWorld(WORLD, [{ code: INSPECT }])
        : frame.executeJavaScript(INSPECT)
    )
  );
  const verdicts = settled.map((result) =>
    result.status === PROMISE_SETTLED_STATUS.fulfilled ? result.value : undefined
  );
  if (verdicts.some((verdict) => verdict === false)) return PAGE_STATE.sensitive;
  return verdicts.every((verdict) => verdict === true) ? PAGE_STATE.safe : PAGE_STATE.unknown;
};

/**
 * @param {PageState} before the page the call ran on
 * @param {PageState} after the page it showed
 * @param {{ acts: boolean, secret: boolean }} call
 */
const captureMark = (before, after, { acts, secret }) => {
  if (secret || before === PAGE_STATE.sensitive || after === PAGE_STATE.sensitive)
    return { eligible: false };
  if (before === PAGE_STATE.safe && after === PAGE_STATE.safe) return { eligible: true };
  if (acts && before !== PAGE_STATE.safe) return { eligible: false };
  return { eligible: false, withheld: true };
};

const SETTLE_MS = 1_500;
/**
 * @param {import("electron").WebContents} guest @returns {Promise<void>}
 */
const settled = (guest) =>
  new Promise((resolve) => {
    if (!guest.isLoading()) {
      resolve(undefined);
      return;
    }
    const done = () => {
      clearTimeout(timer);
      guest.off("did-stop-loading", done);
      resolve(undefined);
    };
    const timer = setTimeout(done, SETTLE_MS);
    guest.once("did-stop-loading", done);
  });

/**
 * @param {import("electron").WebContents} guest
 * @returns {Promise<PageState>}
 */
const lookAt = async (guest) => {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return Promise.race([
    inspectFrames(guest),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(PAGE_STATE.unknown), 500);
    })
  ]).finally(() => clearTimeout(timer));
};

/** @param {{ requireTab: (tabRef: string) => import("./browser-tab.cjs").BrowserTab, hasSessionTab: (sessionId: string, tabRef: string) => boolean }} manager */
function createBrowserLearningCapture(manager) {
  /** @type {WeakSet<import("electron").WebContents>} */
  const watched = new WeakSet();
  /** @type {WeakSet<import("electron").WebContents>} */
  const sensitive = new WeakSet();
  /**
   *  @param {unknown} sessionId @param {unknown} tabRef
   * @returns {Promise<PageState>}
   */
  const pageState = async (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string") return PAGE_STATE.unknown;
    try {
      const tab = manager.requireTab(tabRef);
      if (!manager.hasSessionTab(sessionId, tabRef) || !tab.guest || tab.guest.isDestroyed())
        return PAGE_STATE.unknown;
      const guest = tab.guest;
      if (!watched.has(guest)) {
        watched.add(guest);
        guest.on("did-navigate", () => sensitive.delete(guest));
      }
      if (sensitive.has(guest)) return PAGE_STATE.sensitive;
      let state = await lookAt(guest);
      if (state === PAGE_STATE.unknown) {
        await settled(guest);
        state = await lookAt(guest);
      }
      if (state === PAGE_STATE.sensitive) sensitive.add(guest);
      return state;
    } catch {
      return PAGE_STATE.unknown;
    }
  };

  /**
   *  @template {{ data?: Record<string, unknown> }} T
   * @param {unknown} sessionId @param {Record<string, unknown> | null} operation
   * @param {() => Promise<T>} run @returns {Promise<T>}
   */
  const capture = async (sessionId, operation, run) => {
    if (!operation || !isOneOf(CAPTURED_OPERATIONS, String(operation.type))) return run();
    const before =
      operation.type === OPERATION_TYPE.open && operation.disposition === DISPOSITION.new
        ? PAGE_STATE.safe
        : await pageState(sessionId, operation.tabRef);
    const output = await run();
    const tab = isRecord(output.data?.tab) ? output.data.tab : null;
    const after = await pageState(sessionId, tab?.tab_ref ?? operation.tabRef);
    const procedure_learning = captureMark(before, after, {
      acts: operation.type === OPERATION_TYPE.act,
      secret: operation.secret !== undefined
    });
    return { ...output, data: { ...output.data, procedure_learning } };
  };
  return { capture };
}

module.exports = { createBrowserLearningCapture };
