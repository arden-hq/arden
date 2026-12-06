const { DISPOSITION, OPERATION_TYPE } = require("./browser-tool-operation.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");

const LEARNING_OPERATIONS = new Set([
  OPERATION_TYPE.open,
  OPERATION_TYPE.snapshot,
  OPERATION_TYPE.act,
  OPERATION_TYPE.steps,
  OPERATION_TYPE.wait
]);
const LEARNING_WORLD = 7_312;
const LEARNING_LOOK_TIMEOUT_MS = 100;
const LEARNING_INSPECT = `(() => {
  const credentials = new Set(["current-password", "new-password", "one-time-code"]);
  const safe = root => {
    for (const el of root.querySelectorAll('input[type="password"],[autocomplete]')) {
      if (el.localName === "input" && el.type === "password") return false;
      const tokens = (el.getAttribute("autocomplete") || "").toLowerCase().split(/\\s+/);
      if (tokens.some(t => credentials.has(t) || t.startsWith("cc-"))) return false;
    }
    const walker = document.createTreeWalker(root, 1);
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
      if (el.shadowRoot && !safe(el.shadowRoot)) return false;
    }
    return true;
  };
  try { return safe(document); } catch { return null; }
})()`;

/** @param {{ requireTab: (tabRef: string) => import("./browser-tab.cjs").BrowserTab, hasSessionTab: (sessionId: string, tabRef: string) => boolean }} manager */
function createBrowserLearningCapture(manager) {
  /** @type {WeakSet<import("electron").WebContents>} */
  const watched = new WeakSet();
  /** @type {WeakSet<import("electron").WebContents>} */
  const sensitive = new WeakSet();
  /** @param {import("electron").WebContents} guest @returns {Promise<"safe" | "sensitive" | "unknown">} */
  const lookAt = async (guest) => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    return Promise.race([
      Promise.allSettled(
        guest.mainFrame.framesInSubtree.map((frame) =>
          frame === guest.mainFrame
            ? guest.executeJavaScriptInIsolatedWorld(LEARNING_WORLD, [{ code: LEARNING_INSPECT }])
            : frame.executeJavaScript(LEARNING_INSPECT)
        )
      ).then((settled) => {
        const verdicts = settled.map((r) => (r.status === "fulfilled" ? r.value : undefined));
        if (verdicts.some((v) => v === false)) return /** @type {const} */ ("sensitive");
        return verdicts.every((v) => v === true)
          ? /** @type {const} */ ("safe")
          : /** @type {const} */ ("unknown");
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("unknown"), LEARNING_LOOK_TIMEOUT_MS);
      })
    ]).finally(() => clearTimeout(timer));
  };
  /** @param {unknown} sessionId @param {unknown} tabRef @returns {Promise<"safe" | "sensitive" | "unknown">} */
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
      const state = await lookAt(guest);
      if (state === "sensitive") sensitive.add(guest);
      return state;
    } catch {
      return "unknown";
    }
  };
  /** @param {unknown} sessionId @param {unknown} tabRef */
  const tabIdentity = (sessionId, tabRef) => {
    if (typeof sessionId !== "string" || typeof tabRef !== "string") return null;
    try {
      const tab = manager.requireTab(tabRef);
      if (!manager.hasSessionTab(sessionId, tabRef) || !tab.guest || tab.guest.isDestroyed())
        return null;
      const guest = tab.guest;
      if (!watched.has(guest)) {
        watched.add(guest);
        if (typeof guest.on === "function") {
          guest.on("did-navigate", () => sensitive.delete(guest));
        }
      }
      return {
        guest,
        url: typeof guest.getURL === "function" ? guest.getURL() : "",
        revision: tab.revision,
        wasSensitive: sensitive.has(guest)
      };
    } catch {
      return null;
    }
  };
  /** @param {unknown} sessionId @param {Record<string, unknown>} operation */
  const beforeState = async (sessionId, operation) => {
    if (operation.type === OPERATION_TYPE.snapshot) return null;
    if (operation.type === OPERATION_TYPE.open && operation.disposition === DISPOSITION.new)
      return "safe";
    return pageState(sessionId, operation.tabRef);
  };
  /** @template {{ data?: Record<string, unknown> }} T @param {unknown} sessionId @param {Record<string, unknown> | null} operation @param {() => Promise<T>} run @returns {Promise<T>} */
  const capture = async (sessionId, operation, run) => {
    if (!operation || !isOneOf(LEARNING_OPERATIONS, String(operation.type))) return run();
    if (operation.captureLearning === false) return run();
    const isSnapshot = operation.type === OPERATION_TYPE.snapshot;
    const beforeSnap = isSnapshot ? tabIdentity(sessionId, operation.tabRef) : null;
    let navigatedDuringSnapshot = false;
    const onSnapshotNavigate = () => {
      navigatedDuringSnapshot = true;
    };
    const trackedGuest =
      beforeSnap !== null && typeof beforeSnap.guest.on === "function" ? beforeSnap.guest : null;
    if (trackedGuest !== null) {
      trackedGuest.on("did-navigate", onSnapshotNavigate);
      trackedGuest.on("did-navigate-in-page", onSnapshotNavigate);
    }
    let output;
    /** @type {"safe" | "sensitive" | "unknown" | null} */
    let before;
    /** @type {"safe" | "sensitive" | "unknown"} */
    let after;
    let afterSnap = null;
    try {
      before = await beforeState(sessionId, operation);
      output = await run();
      const tab = isRecord(output.data?.tab) ? output.data.tab : null;
      const targetTabRef = tab?.tab_ref ?? operation.tabRef;
      after = await pageState(sessionId, targetTabRef);
      if (isSnapshot) afterSnap = tabIdentity(sessionId, targetTabRef);
    } finally {
      if (trackedGuest !== null) {
        if (typeof trackedGuest.removeListener === "function") {
          trackedGuest.removeListener("did-navigate", onSnapshotNavigate);
          trackedGuest.removeListener("did-navigate-in-page", onSnapshotNavigate);
        } else if (typeof trackedGuest.off === "function") {
          trackedGuest.off("did-navigate", onSnapshotNavigate);
          trackedGuest.off("did-navigate-in-page", onSnapshotNavigate);
        }
      }
    }
    /** @type {"safe" | "sensitive" | "unknown"} */
    let resolvedBefore;
    if (isSnapshot) {
      if (beforeSnap === null) {
        resolvedBefore = "unknown";
      } else if (beforeSnap.wasSensitive) {
        resolvedBefore = "sensitive";
      } else if (
        navigatedDuringSnapshot ||
        afterSnap === null ||
        afterSnap.guest !== beforeSnap.guest ||
        afterSnap.url !== beforeSnap.url ||
        afterSnap.revision !== beforeSnap.revision
      ) {
        resolvedBefore = "unknown";
      } else {
        resolvedBefore = after;
      }
    } else {
      resolvedBefore = before ?? after;
    }
    const acts = operation.type === OPERATION_TYPE.act || operation.type === OPERATION_TYPE.steps;
    const secret = operation.secret !== undefined;
    let procedure_learning;
    if (secret || resolvedBefore === "sensitive" || after === "sensitive")
      procedure_learning = { eligible: false };
    else if (resolvedBefore === "safe" && after === "safe") procedure_learning = { eligible: true };
    else if (acts && resolvedBefore !== "safe") procedure_learning = { eligible: false };
    else procedure_learning = { eligible: false, withheld: true };
    return { ...output, data: { ...output.data, procedure_learning } };
  };
  return { capture };
}

module.exports = { createBrowserLearningCapture };
