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
 * What every form control of a frame holds, as digits only, and how many frames sit in it. Read
 * in a private world: `input`, `textarea` and `select` values and the text of `contenteditable`
 * elements, in the document and in every open shadow root. The digits go to the main process
 * only, which compares them with the typed card; they never reach the engine.
 */
const CONTROL_DIGITS = `(() => {
  const digits = [];
  const frames = [];
  const visit = (root) => {
    for (const element of root.querySelectorAll("*")) {
      const tag = element.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") digits.push(String(element.value ?? ""));
      else if (element.isContentEditable && !(element.parentElement && element.parentElement.isContentEditable))
        digits.push(String(element.textContent ?? ""));
      if (tag === "IFRAME" || tag === "FRAME") frames.push(element);
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  globalThis.__ardenFrames = frames;
  return {
    digits: digits.map((value) => value.replace(/[^0-9]/g, "").slice(0, 512)).filter((value) => value.length >= 3),
    frames: frames.length
  };
})()`;

/** The deepest frames Arden looks into; a page nested deeper is not checked, so it holds. */
const MAX_FRAME_DEPTH = 8;

/**
 * The digits every form control in the tab holds, in the top page and in every frame, however
 * deep in shadow roots or frames, or undefined when any frame could not be checked (a frame
 * Arden cannot reach, one that navigates during the check, any error): the caller treats that as
 * "still holds the card".
 * @param {object} contents @param {Debugger} debuggerApi
 * @returns {Promise<string[] | undefined>}
 */
async function controlDigits(contents, debuggerApi) {
  const top = await topFrameId(debuggerApi);
  if (top === undefined) return undefined;
  /** @type {string[]} */
  const found = [];
  /**
   * @param {string} frameId @param {string | undefined} session
   * @returns {Promise<{ digits: string[], frames: number, contextId: number } | undefined>}
   */
  const inspect = async (frameId, session) => {
    try {
      const world = await debuggerApi.sendCommand(
        "Page.createIsolatedWorld",
        { frameId, worldName: WORLD_NAME },
        session
      );
      const contextId = world?.executionContextId;
      const read = await debuggerApi.sendCommand(
        "Runtime.evaluate",
        { expression: CONTROL_DIGITS, contextId, returnByValue: true },
        session
      );
      const value = read?.result?.value;
      if (!isRecord(value) || !Array.isArray(value.digits) || typeof value.frames !== "number")
        return undefined;
      return {
        digits: value.digits.filter((item) => typeof item === "string"),
        frames: value.frames,
        contextId
      };
    } catch {
      return undefined;
    }
  };
  /** @param {string} frameId @param {string | undefined} session @param {number} depth @returns {Promise<boolean>} */
  const visit = async (frameId, session, depth) => {
    if (depth > MAX_FRAME_DEPTH) return false;
    let reach = session;
    let here = await inspect(frameId, reach);
    if (here === undefined && depth > 0) {
      // A frame from another site is its own target.
      reach = await frameSession(contents, debuggerApi, frameId);
      here = reach === undefined ? undefined : await inspect(frameId, reach);
    }
    if (here === undefined) return false;
    found.push(...here.digits);
    for (let index = 0; index < here.frames; index += 1) {
      const element = await debuggerApi
        .sendCommand(
          "Runtime.evaluate",
          {
            expression: `globalThis.__ardenFrames[${index}]`,
            contextId: here.contextId,
            returnByValue: false
          },
          reach
        )
        .catch(() => undefined);
      const objectId = element?.result?.objectId;
      const child = await frameOf(
        debuggerApi,
        typeof objectId === "string" ? objectId : undefined,
        reach
      );
      if (child === undefined || !(await visit(child, reach, depth + 1))) return false;
    }
    return true;
  };
  return (await visit(top, undefined, 0)) ? found : undefined;
}

/**
 * Whether any form control of the tab still holds a typed card: a control's digits contain a
 * typed number, or contain a typed security code (so "737 " and "0737" count). Unsure is yes.
 * @param {import("./browser-manager.cjs").BrowserTab} tab
 * @param {{ numbers: readonly string[], codes: readonly string[] }} typed
 */
async function cardStillInForm(tab, typed) {
  const contents = tab.guest;
  const debuggerApi = contents && !contents.isDestroyed() ? contents.debugger : null;
  if (!contents || !debuggerApi?.isAttached()) return true;
  const digits = await controlDigits(contents, debuggerApi);
  if (digits === undefined) return true;
  const values = [...typed.numbers, ...typed.codes].filter((value) => value.length > 0);
  return digits.some((held) => values.some((value) => held.includes(value)));
}

module.exports = {
  cardStillInForm,
  checkFocus,
  frameOf,
  frameSession,
  topFrameId,
  typedIntoChecked
};
