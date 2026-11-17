const { isRecord } = require("./unknown.cjs");

/**
 * The one check of the focused field before Arden types a saved secret (a password or a card
 * field), and the one confirmation after. Both run in a private script world of the frame
 * (`Page.createIsolatedWorld`), so the page cannot fake their answers: it can neither redefine
 * what the check calls nor see it run.
 */

/**
 * The facts: the frame's origin and the origins of the frames around it (from the browser), and
 * the focused element: none, a frame, some other element, or an input that takes text, with
 * whether it is a password field and which card field it says it is.
 */
const FIELD_CHECK = `(() => {
  const AUTOCOMPLETE = { "cc-number": "number", "cc-exp": "exp", "cc-exp-month": "month", "cc-exp-year": "year", "cc-csc": "csc", "cc-name": "name" };
  const NAMES = {
    cardnumber: "number", ccnumber: "number", cardno: "number", creditcardnumber: "number",
    cvc: "csc", cvv: "csc", csc: "csc", cvc2: "csc", cvv2: "csc", securitycode: "csc", cardcvc: "csc",
    exp: "exp", expiry: "exp", expdate: "exp", expirationdate: "exp", ccexp: "exp", cardexpiry: "exp",
    expmonth: "month", ccexpmonth: "month", expirymonth: "month",
    expyear: "year", ccexpyear: "year", expiryyear: "year",
    ccname: "name", cardname: "name", nameoncard: "name", cardholder: "name", cardholdername: "name"
  };
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  const origin = location.origin;
  const ancestors = Array.from(location.ancestorOrigins || []);
  if (!element || element === document.body || element === document.documentElement)
    return { origin, ancestors, field: "none" };
  if (["IFRAME", "FRAME", "OBJECT", "EMBED"].includes(element.tagName))
    return { origin, ancestors, field: "frame" };
  const type = String(element.type).toLowerCase();
  if (element.tagName !== "INPUT" || !["text", "tel", "number", "password", ""].includes(type) || element.disabled || element.readOnly)
    return { origin, ancestors, field: "other" };
  const tokens = String(element.getAttribute("autocomplete") || "").toLowerCase().split(/\\s+/).filter(Boolean);
  const named = [element.getAttribute("name"), element.id].map((value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, ""));
  const kind = AUTOCOMPLETE[tokens[tokens.length - 1] || ""] || named.map((name) => NAMES[name]).find(Boolean);
  try { element.select(); } catch {}
  return { origin, ancestors, field: "input", password: type === "password", kind: kind || null, placeholder: String(element.placeholder || "").slice(0, 40), maxLength: element.maxLength };
})()`;

const FOCUSED_ELEMENT = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  return element;
})()`;

/** Whether the checked element still has the focus, and what it now holds. */
const TYPED_INTO = `function () {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  return { focused: element === this, value: String(this.value ?? "") };
}`;

/**
 * Leaves the element out of the accessibility tree every page read is built from. The page could
 * take the attribute off again, so `HELD` is asked after each read too.
 */
const HIDE = `function () { this.setAttribute("aria-hidden", "true"); return this.isConnected; }`;
const HELD = `function () { return this.isConnected && this.getAttribute("aria-hidden") === "true"; }`;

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
      { expression: FOCUSED_ELEMENT, contextId, returnByValue: false },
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
 */
async function typedIntoChecked(debuggerApi, session, element, typed) {
  if (element === undefined) return false;
  const found = await onElement(debuggerApi, session, element, TYPED_INTO).catch(() => undefined);
  if (!isRecord(found) || found.focused !== true || typeof found.value !== "string") return false;
  const digits = (/** @type {string} */ text) => text.replace(/[^0-9]/g, "");
  return /^[0-9 /]+$/.test(typed)
    ? digits(found.value) === digits(typed)
    : found.value.trim() === typed.trim();
}

/**
 * @typedef {{ session: string | undefined, element: string }} HeldField
 *   A field Arden typed a card value into: its frame's session and its handle.
 */

/**
 * Takes each typed field out of what a page read sees. A field whose page is gone is dropped (its
 * value went with it); a field the page has taken out of the document or replaced answers false.
 * @param {Debugger} debuggerApi @param {HeldField[]} fields
 * @param {"hide" | "check"} step
 * @returns {Promise<{ held: boolean, kept: HeldField[] }>}
 */
async function holdFields(debuggerApi, fields, step) {
  let held = true;
  /** @type {HeldField[]} */
  const kept = [];
  for (const field of fields) {
    const answer = await onElement(
      debuggerApi,
      field.session,
      field.element,
      step === "hide" ? HIDE : HELD
    ).then(
      (value) => ({ alive: true, value }),
      () => ({ alive: false, value: undefined })
    );
    if (!answer.alive) continue;
    kept.push(field);
    if (answer.value !== true) held = false;
  }
  return { held, kept };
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
 * @param {Debugger} debuggerApi @param {string | undefined} element the top page's focused element
 */
async function frameOf(debuggerApi, element) {
  if (element === undefined) return undefined;
  const described = await debuggerApi
    .sendCommand("DOM.describeNode", { objectId: element })
    .catch(() => undefined);
  const frameId = described?.node?.frameId;
  return typeof frameId === "string" ? frameId : undefined;
}

module.exports = {
  checkFocus,
  frameOf,
  frameSession,
  holdFields,
  topFrameId,
  typedIntoChecked
};
