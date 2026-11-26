const { isRecord } = require("./unknown.cjs");

/**
 * The one check of the focused field before Arden types a saved secret (a password or a card
 * field), and the one confirmation after. Both run in a private script world of the frame
 * (`Page.createIsolatedWorld`), so the page cannot fake their answers: it can neither redefine
 * what the check calls nor see it run.
 */

/**
 * The facts about one element: the frame's origin and the origins of the frames around it (from
 * the browser), and the element: none, a frame, some other element, or an input that takes text,
 * with whether it is a password field and which card field it says it is.
 */
const FACTS = `function (element) {
  const AUTOCOMPLETE = { "cc-number": "number", "cc-exp": "exp", "cc-exp-month": "month", "cc-exp-year": "year", "cc-csc": "csc", "cc-name": "name" };
  const NAMES = {
    cardnumber: "number", ccnumber: "number", cardno: "number", creditcardnumber: "number",
    cvc: "csc", cvv: "csc", csc: "csc", cvc2: "csc", cvv2: "csc", securitycode: "csc", cardcvc: "csc",
    exp: "exp", expiry: "exp", expdate: "exp", expirationdate: "exp", ccexp: "exp", cardexpiry: "exp",
    expmonth: "month", ccexpmonth: "month", expirymonth: "month",
    expyear: "year", ccexpyear: "year", expiryyear: "year",
    ccname: "name", cardname: "name", nameoncard: "name", cardholder: "name", cardholdername: "name"
  };
  const origin = location.origin;
  const ancestors = Array.from(location.ancestorOrigins || []);
  if (!element || !element.isConnected || element === document.body || element === document.documentElement)
    return { origin, ancestors, field: "none" };
  // Only an iframe may hold a payment form Arden types into; a frame, object or embed is not one.
  if (element.tagName === "IFRAME") return { origin, ancestors, field: "frame" };
  if (["FRAME", "OBJECT", "EMBED"].includes(element.tagName)) return { origin, ancestors, field: "other" };
  const type = String(element.type).toLowerCase();
  if (element.tagName !== "INPUT" || !["text", "tel", "number", "password", ""].includes(type) || element.disabled || element.readOnly)
    return { origin, ancestors, field: "other" };
  const tokens = String(element.getAttribute("autocomplete") || "").toLowerCase().split(/\\s+/).filter(Boolean);
  const named = [element.getAttribute("name"), element.id].map((value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, ""));
  const kind = AUTOCOMPLETE[tokens[tokens.length - 1] || ""] || named.map((name) => NAMES[name]).find(Boolean);
  return { origin, ancestors, field: "input", password: type === "password", kind: kind || null, placeholder: String(element.placeholder || "").slice(0, 40), maxLength: element.maxLength };
}`;

/** The focused element of the frame, through open shadow roots. */
const FOCUSED = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  return element;
})()`;

/** The facts about the focused element, which is selected so typing replaces what it holds. */
const FIELD_CHECK = `(() => {
  const element = ${FOCUSED};
  const facts = (${FACTS})(element);
  if (facts.field === "input") try { element.select(); } catch {}
  return facts;
})()`;

/** Whether the checked element still has the focus, and what it now holds. */
const TYPED_INTO = `function () {
  const now = ${FOCUSED};
  return {
    focused: now === this,
    movedOn: !!now && now !== this && now.tagName === "INPUT" && now.ownerDocument === this.ownerDocument,
    value: String(this.value ?? "")
  };
}`;

/**
 * Where to click an element, in its frame's own coordinates: scrolled into view, the middle of its
 * box, and whether a click there lands on it (and not on something drawn over it).
 */
const CLICK_SPOT = `function () {
  this.scrollIntoView({ block: "center", inline: "center" });
  const box = this.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const root = this.getRootNode();
  const hit = (typeof root.elementFromPoint === "function" ? root : document).elementFromPoint(x, y);
  return { x, y, lands: this.isConnected && box.width > 0 && box.height > 0 && (hit === this || this.contains(hit)) };
}`;

/** Where a point inside an iframe sits in the page around it, and whether that point is the frame. */
const IN_FRAME = `function (x, y) {
  const box = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const left = box.left + this.clientLeft + parseFloat(style.paddingLeft);
  const top = box.top + this.clientTop + parseFloat(style.paddingTop);
  const root = this.getRootNode();
  const hit = (typeof root.elementFromPoint === "function" ? root : document).elementFromPoint(left + x, top + y);
  return { x: left + x, y: top + y, lands: hit === this };
}`;

const WORLD_NAME = "arden-field-check";

/**
 * @typedef {{
 *   sendCommand: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>,
 * }} Debugger
 * @typedef {{ origin?: unknown, ancestors?: unknown, field?: unknown, password?: unknown, kind?: unknown, placeholder?: unknown, maxLength?: unknown }} FieldFacts
 * @typedef {{ facts: FieldFacts | null, element: string | undefined }} Focus
 */

/** @param {Debugger} debuggerApi @returns {Promise<string | undefined>} */
async function topFrameId(debuggerApi) {
  const tree = await debuggerApi.sendCommand("Page.getFrameTree").catch(() => undefined);
  const id = tree?.frameTree?.frame?.id;
  return typeof id === "string" ? id : undefined;
}

/**
 * Checks the focused field of one frame in a private world: its facts, and a handle on the element
 * itself (kept by the caller to confirm the typing and to keep its value out of later reads).
 * @param {Debugger} debuggerApi @param {string} frameId @param {string | undefined} session
 * @returns {Promise<Focus>}
 */
async function checkFocus(debuggerApi, frameId, session) {
  try {
    const world = await debuggerApi.sendCommand(
      "Page.createIsolatedWorld",
      { frameId, worldName: WORLD_NAME },
      session
    );
    const contextId = world?.executionContextId;
    const read = await debuggerApi.sendCommand(
      "Runtime.evaluate",
      { expression: FIELD_CHECK, contextId, returnByValue: true },
      session
    );
    const facts = isRecord(read?.result?.value) ? read.result.value : null;
    const handle = await debuggerApi.sendCommand(
      "Runtime.evaluate",
      { expression: FOCUSED, contextId, returnByValue: false },
      session
    );
    const objectId = handle?.result?.objectId;
    return { facts, element: typeof objectId === "string" ? objectId : undefined };
  } catch {
    return { facts: null, element: undefined };
  }
}

/**
 * Runs one function on a kept element in its private world.
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string} element
 * @param {string} declaration
 */
async function onElement(debuggerApi, session, element, declaration) {
  const called = await debuggerApi.sendCommand(
    "Runtime.callFunctionOn",
    { objectId: element, functionDeclaration: declaration, returnByValue: true },
    session
  );
  return called?.result?.value;
}

/**
 * Whether the text went into the element that was checked: it still has the focus, and holds what
 * was typed (digits compared alone, since pages space a card number or an expiry their own way).
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string | undefined} element
 * @param {string} typed
 * @param {{ movesOn?: boolean }} [options] movesOn: a card form may move the focus on to its next
 *   field once one is complete (Stripe's frames do, found live); then the focus may be on another
 *   input of the same document, as long as the checked element holds the text.
 */
async function typedIntoChecked(debuggerApi, session, element, typed, { movesOn = false } = {}) {
  if (element === undefined) return false;
  const found = await onElement(debuggerApi, session, element, TYPED_INTO).catch(() => undefined);
  if (!isRecord(found) || typeof found.value !== "string") return false;
  if (found.focused !== true && !(movesOn && found.movedOn === true)) return false;
  const digits = (/** @type {string} */ text) => text.replace(/[^0-9]/g, "");
  return /^[0-9 /]+$/.test(typed)
    ? digits(found.value) === digits(typed)
    : found.value.trim() === typed.trim();
}

/**
 * Arden's own debugging session for each cross-site frame of a tab, kept while the frame lives.
 * Detaching it was found (live, Electron 43) to drop the browser daemon's view of that frame, so
 * a session is attached once per frame and reused; it ends with the frame.
 * @type {WeakMap<object, Map<string, string>>}
 */
const frameSessions = new WeakMap();

/**
 * The session to talk to a frame through: Arden's own for a frame from another site (its own
 * target), or undefined for a frame from the page's own site, reached through the page.
 * @param {object} contents @param {Debugger} debuggerApi @param {string} frameId
 */
async function frameSession(contents, debuggerApi, frameId) {
  const known = frameSessions.get(contents) ?? new Map();
  frameSessions.set(contents, known);
  const kept = known.get(frameId);
  if (kept !== undefined) {
    const alive = await debuggerApi
      .sendCommand("Runtime.evaluate", { expression: "1", returnByValue: true }, kept)
      .then(
        () => true,
        () => false
      );
    if (alive) return kept;
    known.delete(frameId);
  }
  const attached = await debuggerApi
    .sendCommand("Target.attachToTarget", { targetId: frameId, flatten: true })
    .catch(() => undefined);
  if (typeof attached?.sessionId !== "string") return undefined;
  known.set(frameId, attached.sessionId);
  return attached.sessionId;
}

/**
 * The frame the top page's focus is in, as the browser names it, or undefined.
 * @param {Debugger} debuggerApi @param {string | undefined} element a frame element
 * @param {string | undefined} [session] the session the element was found through
 */
async function frameOf(debuggerApi, element, session = undefined) {
  if (element === undefined) return undefined;
  const described = await debuggerApi
    .sendCommand("DOM.describeNode", { objectId: element }, session)
    .catch(() => undefined);
  const frameId = described?.node?.frameId;
  return typeof frameId === "string" ? frameId : undefined;
}

/**
 * The node id the browser gives an element: the same in every debugging session for the element's
 * whole life, so an element found while the agent's connection was there can be found again by
 * Arden alone after it is gone.
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string | undefined} element
 * @returns {Promise<number | undefined>}
 */
async function nodeOf(debuggerApi, session, element) {
  if (element === undefined) return undefined;
  const described = await debuggerApi
    .sendCommand("DOM.describeNode", { objectId: element }, session)
    .catch(() => undefined);
  const node = described?.node?.backendNodeId;
  return typeof node === "number" ? node : undefined;
}

/**
 * The element with that node id, as a handle in a fresh private world of its frame, or undefined
 * when it is gone.
 * @param {Debugger} debuggerApi @param {string} frameId @param {string | undefined} session
 * @param {number | undefined} node
 * @returns {Promise<string | undefined>}
 */
async function elementOf(debuggerApi, frameId, session, node) {
  if (node === undefined) return undefined;
  try {
    const world = await debuggerApi.sendCommand(
      "Page.createIsolatedWorld",
      { frameId, worldName: WORLD_NAME },
      session
    );
    const resolved = await debuggerApi.sendCommand(
      "DOM.resolveNode",
      { backendNodeId: node, executionContextId: world?.executionContextId },
      session
    );
    const objectId = resolved?.object?.objectId;
    return typeof objectId === "string" ? objectId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The facts about a kept element, as the focus check reads them.
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string} element
 * @returns {Promise<FieldFacts | null>}
 */
async function factsOf(debuggerApi, session, element) {
  const facts = await onElement(
    debuggerApi,
    session,
    element,
    `function () { return (${FACTS})(this); }`
  ).catch(() => undefined);
  return isRecord(facts) ? facts : null;
}

/**
 * Clicks a kept element with the mouse, as a person would, through Arden's own debugger: in the
 * middle of its box, only when a click there lands on it; for an element in a frame, only when
 * that point of the page is the frame. Returns whether it clicked.
 * @param {Debugger} debuggerApi
 * @param {{ topFrame: string, frameId: string, session: string | undefined, element: string, scale: number }} target
 */
async function clickElement(debuggerApi, { topFrame, frameId, session, element, scale }) {
  /** @type {{ x: number, y: number } | undefined} */
  let point;
  try {
    let owner;
    if (frameId !== topFrame) {
      const found = await debuggerApi.sendCommand("DOM.getFrameOwner", { frameId });
      owner = await elementOf(debuggerApi, topFrame, undefined, found?.backendNodeId);
      if (owner === undefined) return false;
      await onElement(debuggerApi, undefined, owner, CLICK_SPOT);
    }
    const spot = await onElement(debuggerApi, session, element, CLICK_SPOT);
    if (!isRecord(spot) || spot.lands !== true) return false;
    const inner = { x: Number(spot.x), y: Number(spot.y) };
    if (owner === undefined) point = inner;
    else {
      const outer = await debuggerApi.sendCommand(
        "Runtime.callFunctionOn",
        {
          objectId: owner,
          functionDeclaration: IN_FRAME,
          arguments: [{ value: inner.x }, { value: inner.y }],
          returnByValue: true
        },
        undefined
      );
      const placed = outer?.result?.value;
      if (!isRecord(placed) || placed.lands !== true) return false;
      point = { x: Number(placed.x), y: Number(placed.y) };
    }
  } catch {
    return false;
  }
  if (point === undefined || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
  const at = { x: point.x * scale, y: point.y * scale };
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await debuggerApi.sendCommand("Input.dispatchMouseEvent", {
      type,
      ...at,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1
    });
  return true;
}

const FIELD_KIND = Object.freeze({ input: "input", frame: "frame" });

module.exports = {
  FIELD_KIND,
  checkFocus,
  clickElement,
  elementOf,
  factsOf,
  nodeOf,
  frameOf,
  frameSession,
  topFrameId,
  typedIntoChecked
};
