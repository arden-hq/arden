const { CDP_METHOD, CDP_MOUSE_BUTTON, CDP_MOUSE_EVENT } = require("./cdp-values.cjs");
const { fieldOf, isRecord } = require("./unknown.cjs");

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

const FOCUSED = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  return element;
})()`;

const FIELD_CHECK = `(() => {
  const element = ${FOCUSED};
  const facts = (${FACTS})(element);
  if (facts.field === "input") try { element.select(); } catch {}
  return facts;
})()`;

const TYPED_INTO = `function () {
  const now = ${FOCUSED};
  return {
    focused: now === this,
    movedOn: !!now && now !== this && now.tagName === "INPUT" && now.ownerDocument === this.ownerDocument,
    value: String(this.value ?? "")
  };
}`;

const CLICK_SPOT = `function () {
  this.scrollIntoView({ block: "center", inline: "center" });
  const box = this.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const root = this.getRootNode();
  const hit = (typeof root.elementFromPoint === "function" ? root : document).elementFromPoint(x, y);
  return { x, y, lands: this.isConnected && box.width > 0 && box.height > 0 && (hit === this || this.contains(hit)) };
}`;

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
 *   sendCommand: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>,
 * }} Debugger
 * @typedef {{ origin?: unknown, ancestors?: unknown, field?: unknown, password?: unknown, kind?: unknown, placeholder?: unknown, maxLength?: unknown }} FieldFacts
 * @typedef {{ facts: FieldFacts | null, element: string | undefined }} Focus
 */

/** @param {Debugger} debuggerApi @returns {Promise<string | undefined>} */
async function topFrameId(debuggerApi) {
  const tree = await debuggerApi.sendCommand(CDP_METHOD.getFrameTree).catch(() => undefined);
  const id = fieldOf(fieldOf(fieldOf(tree, "frameTree"), "frame"), "id");
  return typeof id === "string" ? id : undefined;
}

/**
 * @param {Debugger} debuggerApi @param {string} frameId @param {string | undefined} session
 * @returns {Promise<Focus>}
 */
async function checkFocus(debuggerApi, frameId, session) {
  try {
    const world = await debuggerApi.sendCommand(
      CDP_METHOD.createIsolatedWorld,
      { frameId, worldName: WORLD_NAME },
      session
    );
    const contextId = fieldOf(world, "executionContextId");
    const read = await debuggerApi.sendCommand(
      CDP_METHOD.evaluate,
      { expression: FIELD_CHECK, contextId, returnByValue: true },
      session
    );
    const value = fieldOf(fieldOf(read, "result"), "value");
    const facts = isRecord(value) ? value : null;
    const handle = await debuggerApi.sendCommand(
      CDP_METHOD.evaluate,
      { expression: FOCUSED, contextId, returnByValue: false },
      session
    );
    const objectId = fieldOf(fieldOf(handle, "result"), "objectId");
    return { facts, element: typeof objectId === "string" ? objectId : undefined };
  } catch {
    return { facts: null, element: undefined };
  }
}

/**
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string} element
 * @param {string} declaration
 */
async function onElement(debuggerApi, session, element, declaration) {
  const called = await debuggerApi.sendCommand(
    CDP_METHOD.callFunctionOn,
    { objectId: element, functionDeclaration: declaration, returnByValue: true },
    session
  );
  return fieldOf(fieldOf(called, "result"), "value");
}

/**
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string | undefined} element
 * @param {string} typed
 * @param {{ movesOn?: boolean }} [options]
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

/** @type {WeakMap<object, Map<string, string>>} */
const frameSessions = new WeakMap();

/** @param {object} contents @param {Debugger} debuggerApi @param {string} frameId */
async function frameSession(contents, debuggerApi, frameId) {
  const known = frameSessions.get(contents) ?? new Map();
  frameSessions.set(contents, known);
  const kept = known.get(frameId);
  if (kept !== undefined) {
    const alive = await debuggerApi
      .sendCommand(CDP_METHOD.evaluate, { expression: "1", returnByValue: true }, kept)
      .then(
        () => true,
        () => false
      );
    if (alive) return kept;
    known.delete(frameId);
  }
  const attached = await debuggerApi
    .sendCommand(CDP_METHOD.attachToTarget, { targetId: frameId, flatten: true })
    .catch(() => undefined);
  const sessionId = fieldOf(attached, "sessionId");
  if (typeof sessionId !== "string") return undefined;
  known.set(frameId, sessionId);
  return sessionId;
}

/**
 * @param {Debugger} debuggerApi @param {string | undefined} element
 * @param {string | undefined} [session]
 */
async function frameOf(debuggerApi, element, session = undefined) {
  if (element === undefined) return undefined;
  const described = await debuggerApi
    .sendCommand(CDP_METHOD.describeNode, { objectId: element }, session)
    .catch(() => undefined);
  const frameId = fieldOf(fieldOf(described, "node"), "frameId");
  return typeof frameId === "string" ? frameId : undefined;
}

/**
 * @param {Debugger} debuggerApi @param {string | undefined} session @param {string | undefined} element
 * @returns {Promise<number | undefined>}
 */
async function nodeOf(debuggerApi, session, element) {
  if (element === undefined) return undefined;
  const described = await debuggerApi
    .sendCommand(CDP_METHOD.describeNode, { objectId: element }, session)
    .catch(() => undefined);
  const node = fieldOf(fieldOf(described, "node"), "backendNodeId");
  return typeof node === "number" ? node : undefined;
}

/**
 * @param {Debugger} debuggerApi @param {string} frameId @param {string | undefined} session
 * @param {number | undefined} node
 * @returns {Promise<string | undefined>}
 */
async function elementOf(debuggerApi, frameId, session, node) {
  if (node === undefined) return undefined;
  try {
    const world = await debuggerApi.sendCommand(
      CDP_METHOD.createIsolatedWorld,
      { frameId, worldName: WORLD_NAME },
      session
    );
    const resolved = await debuggerApi.sendCommand(
      CDP_METHOD.resolveNode,
      { backendNodeId: node, executionContextId: fieldOf(world, "executionContextId") },
      session
    );
    const objectId = fieldOf(fieldOf(resolved, "object"), "objectId");
    return typeof objectId === "string" ? objectId : undefined;
  } catch {
    return undefined;
  }
}

/**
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
 * @param {Debugger} debuggerApi
 * @param {{ topFrame: string, frameId: string, session: string | undefined, element: string, scale: number }} target
 */
async function clickElement(debuggerApi, { topFrame, frameId, session, element, scale }) {
  /** @type {{ x: number, y: number } | undefined} */
  let point;
  try {
    let owner;
    if (frameId !== topFrame) {
      const found = await debuggerApi.sendCommand(CDP_METHOD.getFrameOwner, { frameId });
      const ownerNode = fieldOf(found, "backendNodeId");
      if (typeof ownerNode !== "number") return false;
      owner = await elementOf(debuggerApi, topFrame, undefined, ownerNode);
      if (owner === undefined) return false;
      await onElement(debuggerApi, undefined, owner, CLICK_SPOT);
    }
    const spot = await onElement(debuggerApi, session, element, CLICK_SPOT);
    if (!isRecord(spot) || spot.lands !== true) return false;
    const inner = { x: Number(spot.x), y: Number(spot.y) };
    if (owner === undefined) point = inner;
    else {
      const outer = await debuggerApi.sendCommand(
        CDP_METHOD.callFunctionOn,
        {
          objectId: owner,
          functionDeclaration: IN_FRAME,
          arguments: [{ value: inner.x }, { value: inner.y }],
          returnByValue: true
        },
        undefined
      );
      const placed = fieldOf(fieldOf(outer, "result"), "value");
      if (!isRecord(placed) || placed.lands !== true) return false;
      point = { x: Number(placed.x), y: Number(placed.y) };
    }
  } catch {
    return false;
  }
  if (point === undefined || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
  const at = { x: point.x * scale, y: point.y * scale };
  for (const type of [
    CDP_MOUSE_EVENT.mouseMoved,
    CDP_MOUSE_EVENT.mousePressed,
    CDP_MOUSE_EVENT.mouseReleased
  ])
    await debuggerApi.sendCommand(CDP_METHOD.dispatchMouseEvent, {
      type,
      ...at,
      button: type === CDP_MOUSE_EVENT.mouseMoved ? CDP_MOUSE_BUTTON.none : CDP_MOUSE_BUTTON.left,
      buttons: type === CDP_MOUSE_EVENT.mousePressed ? 1 : 0,
      clickCount: type === CDP_MOUSE_EVENT.mouseMoved ? 0 : 1
    });
  return true;
}

const FIELD_KIND = Object.freeze({ input: "input", frame: "frame", none: "none" });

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
