const { isRecord } = require("./unknown.cjs");

const WORLD = 7_312;
// One document and its shadow roots. Frames are inspected one by one from the
// main process, so a cross-origin frame (a captcha, a payment field) is read
// like any other instead of counting as unsafe because the page cannot see it.
// Electron runs child frames only in their own page world, so a hostile frame
// could answer "safe"; a password typed by Arden is still caught by its secret.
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
 * @returns {Promise<"safe" | "sensitive" | "unknown">}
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
    result.status === "fulfilled" ? result.value : undefined
  );
  if (verdicts.some((verdict) => verdict === false)) return "sensitive";
  return verdicts.every((verdict) => verdict === true) ? "safe" : "unknown";
};

/**
 * @param {"safe" | "sensitive" | "unknown"} before the page the call ran on
 * @param {"safe" | "sensitive" | "unknown"} after the page it showed
 * @param {{ acts: boolean, secret: boolean }} call
 */
const captureMark = (before, after, { acts, secret }) => {
  if (secret || before === "sensitive" || after === "sensitive") return { eligible: false };
  if (before === "safe" && after === "safe") return { eligible: true };
  if (acts && before !== "safe") return { eligible: false };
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
 * @returns {Promise<"safe" | "sensitive" | "unknown">}
 */
const lookAt = async (guest) => {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return Promise.race([
    inspectFrames(guest),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("unknown"), 500);
    })
  ]).finally(() => clearTimeout(timer));
};

/** @param {{ requireTab: (tabRef: string) => import("./browser-manager.cjs").BrowserTab, hasSessionTab: (sessionId: string, tabRef: string) => boolean }} manager */
function createBrowserLearningCapture(manager) {
  /** @type {WeakSet<import("electron").WebContents>} */
  const watched = new WeakSet();
  /** @type {WeakSet<import("electron").WebContents>} */
  const sensitive = new WeakSet();
  /**
   *  @param {unknown} sessionId @param {unknown} tabRef
   * @returns {Promise<"safe" | "sensitive" | "unknown">}
   */
  const pageState = async (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string") return "unknown";
    try {
      const tab = manager.requireTab(tabRef);
      if (!manager.hasSessionTab(sessionId, tabRef) || !tab.guest || tab.guest.isDestroyed())
        return "unknown";
      const guest = tab.guest;
      if (!watched.has(guest)) {
        watched.add(guest);
        guest.on("did-navigate", () => sensitive.delete(guest));
      }
      if (sensitive.has(guest)) return "sensitive";
      let state = await lookAt(guest);
      if (state === "unknown") {
        await settled(guest);
        state = await lookAt(guest);
      }
      if (state === "sensitive") sensitive.add(guest);
      return state;
    } catch {
      return "unknown";
    }
  };

  /**
   *  @template {{ data?: Record<string, unknown> }} T
   * @param {unknown} sessionId @param {Record<string, unknown> | null} operation
   * @param {() => Promise<T>} run @returns {Promise<T>}
   */
  const capture = async (sessionId, operation, run) => {
    if (!operation || !["open", "snapshot", "act", "wait"].includes(String(operation.type)))
      return run();
    const before =
      operation.type === "open" && operation.disposition === "new"
        ? "safe"
        : await pageState(sessionId, operation.tabRef);
    const output = await run();
    const tab = isRecord(output.data?.tab) ? output.data.tab : null;
    const after = await pageState(sessionId, tab?.tab_ref ?? operation.tabRef);
    const procedure_learning = captureMark(before, after, {
      acts: operation.type === "act",
      secret: operation.secret !== undefined || operation.card !== undefined
    });
    return { ...output, data: { ...output.data, procedure_learning } };
  };
  return { capture };
}

module.exports = { createBrowserLearningCapture };
