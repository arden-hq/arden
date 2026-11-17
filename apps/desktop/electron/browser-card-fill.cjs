const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { frameDecision, placeAllowed } = require("./vault-card-pay.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");

/**
 * The guarded card fill: Arden types one field of a saved card, in the shop's own page or in a
 * payment frame placed directly in it (VAULT_RESEARCH 6a). Every fact it decides on is read in a
 * private script world (the page cannot fake it) or from the browser itself. Passwords never take
 * this path: the password fill still refuses every frame.
 */

/** Which kinds of card field each requested field may go into. */
const FIELD_KINDS = Object.freeze({
  number: ["number"],
  expiry: ["exp", "month", "year"],
  security_code: ["csc"],
  name: ["name"]
});

const CARD_FIELD_CHECK = `(() => {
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
  if (!kind) return { origin, ancestors, field: "other" };
  try { element.select(); } catch {}
  return { origin, ancestors, field: "card", kind, placeholder: String(element.placeholder || "").slice(0, 40), maxLength: element.maxLength };
})()`;

const FOCUSED_FRAME = `(() => {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement)
    element = element.shadowRoot.activeElement;
  return element && ["IFRAME", "FRAME"].includes(element.tagName) ? element : null;
})()`;

const CARD_ID = /^[0-9a-f]{24}$/;
/** @type {ReadonlySet<"number" | "expiry" | "security_code" | "name">} */
const CARD_FIELDS = new Set(["number", "expiry", "security_code", "name"]);

/**
 * A saved card's field to type, named by the card's id and the field, never a value.
 * @typedef {{ id: string, field: "number" | "expiry" | "security_code" | "name" }} CardFill
 * Only a fill of one field by its node ref, with no value, secret or list beside it.
 * @param {unknown} value
 * @param {{ action: string, alone: boolean, nodeRef: string | undefined }} act
 * @returns {CardFill}
 */
function parseCardFill(value, act) {
  if (act.action !== "fill" || !act.alone || act.nodeRef === undefined)
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "A saved card fills one field by its node ref, with no value"
    );
  const input = isRecord(value) && !Array.isArray(value) ? value : null;
  const field = input?.field;
  if (
    !input ||
    Object.keys(input).some((key) => key !== "id" && key !== "field") ||
    typeof input.id !== "string" ||
    !CARD_ID.test(input.id) ||
    typeof field !== "string" ||
    !isOneOf(CARD_FIELDS, field)
  )
    throw new BrowserToolHostError("invalid_browser_request", "Invalid saved card field");
  return { id: input.id, field };
}

const WORLD_NAME = "arden-card-check";

const CARD_REFUSALS = {
  origin:
    "The page is no longer on the shop the user approved, so nothing was typed. Take a fresh snapshot.",
  field:
    "Arden types a card only into a card field (number, expiry, security code or name on card) that matches the field you named, so nothing was typed. Target that field from a fresh snapshot.",
  nested:
    "The card field is inside a frame within another frame, so Arden did not type the card. Ask the user to pay with Take control.",
  not_direct:
    "The card field's frame is not placed directly in the shop's page, so Arden did not type the card. Ask the user to pay with Take control.",
  not_secure:
    "The card field's frame is not served over https, so Arden did not type the card. Ask the user to pay with Take control.",
  place:
    "The card number, expiry and security code must all go to the same place, and this field is in a different one, so nothing was typed. Ask the user to pay with Take control.",
  moved:
    "The focus or the frame changed while Arden was about to type, so nothing was typed. Take a fresh snapshot.",
  user: "The user took control of this tab, so nothing was typed.",
  unavailable:
    "Arden's browser connection is not ready, so nothing was typed. Take a fresh snapshot and retry."
};

/** @param {string} origin */
const unknownFrame = (origin) =>
  `The card field is in a frame from ${origin}, which is not a payment company Arden knows, so nothing was typed. Ask the user with vault_allow_payment_frame (frame ${origin}), then fill again.`;

/** @param {keyof typeof CARD_REFUSALS} reason */
const refuse = (reason) => new BrowserToolHostError("browser_action_failed", CARD_REFUSALS[reason]);

/**
 * What to type for the expiry, by the field's shape: a month field gets "08"; a year field gets
 * "28", or "2028" when it holds four digits; one field gets "08/28", "08 / 28" when its
 * placeholder spaces the slash, or "08/2028" when it asks for a four-digit year.
 * @param {{ month: number, year: number }} expiry
 * @param {{ kind: string, placeholder?: unknown, maxLength?: unknown }} field
 */
function expiryTyped(expiry, field) {
  const month = String(expiry.month).padStart(2, "0");
  const short = String(expiry.year % 100).padStart(2, "0");
  const placeholder = typeof field.placeholder === "string" ? field.placeholder : "";
  const maxLength = typeof field.maxLength === "number" ? field.maxLength : -1;
  if (field.kind === "month") return month;
  if (field.kind === "year")
    return maxLength === 4 || /yyyy/i.test(placeholder) ? String(expiry.year) : short;
  if (/yyyy/i.test(placeholder)) return `${month}/${expiry.year}`;
  return /\s\/\s/.test(placeholder) ? `${month} / ${short}` : `${month}/${short}`;
}

/**
 * @param {import("./vendor/std.cjs").CardDetails} card
 * @param {keyof typeof FIELD_KINDS} field
 * @param {{ kind: string, placeholder?: unknown, maxLength?: unknown }} focused
 */
function typedFor(card, field, focused) {
  switch (field) {
    case "number":
      return card.number;
    case "expiry":
      return expiryTyped(card.expiry, focused);
    case "security_code":
      return card.securityCode;
    case "name":
      return card.nameOnCard;
  }
}

/**
 * @typedef {{
 *   sendCommand: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>,
 * }} Debugger
 */

/**
 * Runs the field check in a private world of one frame.
 * @param {Debugger} debuggerApi @param {string} frameId @param {string | undefined} session
 * @param {string} expression @param {boolean} byValue
 */
async function inPrivateWorld(debuggerApi, frameId, session, expression, byValue) {
  const world = await debuggerApi.sendCommand(
    "Page.createIsolatedWorld",
    { frameId, worldName: WORLD_NAME },
    session
  );
  const evaluated = await debuggerApi.sendCommand(
    "Runtime.evaluate",
    { expression, contextId: world?.executionContextId, returnByValue: byValue },
    session
  );
  return evaluated?.result;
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
 * target), or undefined for a frame from the shop's own site, reached through the page.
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

/** @param {unknown} value */
const facts = (value) => {
  const result = isRecord(value) ? value : null;
  const read = result && isRecord(result.value) ? result.value : null;
  return read;
};

/**
 * Types one field of a saved card into the focused field of the shop's tab. The caller has
 * checked the snapshot, the tab's profile and site and the open approval.
 * @param {{
 *   adapter: import("./browser-tool-host.cjs").BrowserToolAdapter,
 *   tab: import("./browser-manager.cjs").BrowserTab,
 *   shop: string,
 *   pageOrigin: () => string,
 *   grant: import("./vault-card-pay.cjs").CardGrant,
 *   card: import("./vendor/std.cjs").CardDetails,
 *   field: keyof typeof FIELD_KINDS,
 *   nodeRef: string,
 *   signal: AbortSignal | undefined,
 *   beforeTyping: () => Promise<void>,
 *   onTyped: () => void,
 *   confirm: () => Promise<boolean>,
 * }} input
 * @returns {Promise<{ place: string }>}
 */
async function typeCardField({
  adapter,
  tab,
  shop,
  pageOrigin,
  grant,
  card,
  field,
  nodeRef,
  signal,
  beforeTyping,
  onTyped,
  confirm
}) {
  const click = await adapter
    .execute(tab.id, "click", [nodeRef], { signal, timeoutMs: 10_000 })
    .catch(() => undefined);
  const miss = targetMiss(click);
  if (miss !== undefined) {
    throw new BrowserToolHostError(
      "browser_action_failed",
      `Nothing was typed: ${safeDetail(miss, "no element matched the target").slice(0, 600)} Take a fresh interactive snapshot.`
    );
  }
  const contents = tab.guest;
  const debuggerApi = contents && !contents.isDestroyed() ? contents.debugger : null;
  if (!contents || !debuggerApi?.isAttached()) throw refuse("unavailable");
  if (tab.ownership !== "agent") throw refuse("user");

  /** @type {string | undefined} */
  let session;
  /** Where the field was checked: the top page, or the frame and its session. */
  /** @type {{ frameId: string, session: string | undefined }} */
  let checkedIn;
  const tree = await debuggerApi.sendCommand("Page.getFrameTree").catch(() => undefined);
  const topFrame = tree?.frameTree?.frame?.id;
  if (typeof topFrame !== "string") throw refuse("unavailable");
  checkedIn = { frameId: topFrame, session: undefined };
  const top = facts(
    await inPrivateWorld(debuggerApi, topFrame, undefined, CARD_FIELD_CHECK, true).catch(
      () => undefined
    )
  );
  if (
    pageOrigin() !== shop ||
    top?.origin !== shop ||
    !Array.isArray(top.ancestors) ||
    top.ancestors.length !== 0
  )
    throw refuse("origin");

  /** @type {Record<string, unknown> | null} */
  let focused = top;
  let place = shop;
  if (top.field === "frame") {
    const element = await inPrivateWorld(
      debuggerApi,
      topFrame,
      undefined,
      FOCUSED_FRAME,
      false
    ).catch(() => undefined);
    const objectId = isRecord(element) ? element.objectId : undefined;
    const described =
      typeof objectId === "string"
        ? await debuggerApi.sendCommand("DOM.describeNode", { objectId }).catch(() => undefined)
        : undefined;
    const frameId = described?.node?.frameId;
    if (typeof frameId !== "string") throw refuse("field");
    session = await frameSession(contents, debuggerApi, frameId);
    focused = facts(
      await inPrivateWorld(debuggerApi, frameId, session, CARD_FIELD_CHECK, true).catch(
        () => undefined
      )
    );
    if (focused?.field === "frame") throw refuse("nested");
    const decision = frameDecision({
      shop,
      frameOrigin: focused?.origin,
      ancestors: focused?.ancestors,
      allowed: grant.allowedFrames
    });
    if (decision.kind === "refused") {
      if (decision.reason !== "unknown") throw refuse(decision.reason);
      throw new BrowserToolHostError("browser_action_failed", unknownFrame(decision.origin));
    }
    place = decision.origin;
    checkedIn = { frameId, session };
  }
  const kind = focused?.kind;
  if (focused?.field !== "card" || typeof kind !== "string" || !FIELD_KINDS[field].includes(kind))
    throw refuse("field");
  if (!placeAllowed(grant, field, place)) throw refuse("place");
  if (tab.ownership !== "agent") throw refuse("user");
  if (pageOrigin() !== shop) throw refuse("origin");
  try {
    await beforeTyping();
  } catch {
    throw refuse("unavailable");
  }
  // The page may have moved focus or sent the frame elsewhere while the mark was planted: check
  // again, right before typing, that the same field in the same place has the focus.
  const again = facts(
    await inPrivateWorld(
      debuggerApi,
      checkedIn.frameId,
      checkedIn.session,
      CARD_FIELD_CHECK,
      true
    ).catch(() => undefined)
  );
  const topAgain =
    checkedIn.frameId === topFrame
      ? again
      : facts(
          await inPrivateWorld(debuggerApi, topFrame, undefined, CARD_FIELD_CHECK, true).catch(
            () => undefined
          )
        );
  if (
    again?.origin !== focused?.origin ||
    again?.field !== "card" ||
    again?.kind !== kind ||
    JSON.stringify(again?.ancestors) !== JSON.stringify(focused?.ancestors) ||
    topAgain?.origin !== shop ||
    (checkedIn.frameId !== topFrame && topAgain?.field !== "frame") ||
    pageOrigin() !== shop
  )
    throw refuse("moved");
  // Recorded before typing, so a field whose typing cannot be confirmed still fixes the place.
  if (field !== "name" && grant.place === undefined) grant.place = place;
  let typed = false;
  try {
    await debuggerApi.sendCommand(
      "Input.insertText",
      { text: typedFor(card, field, { ...focused, kind }) },
      session
    );
    typed = true;
  } catch {
  } finally {
    onTyped();
  }
  if (!typed || !(await confirm())) {
    throw new BrowserToolHostError(
      "browser_action_outcome_unknown",
      "Arden started typing the card but could not confirm it. Take a fresh interactive snapshot; do not repeat it blindly.",
      { outcomeUnknown: true }
    );
  }
  return { place };
}

module.exports = { expiryTyped, parseCardFill, typeCardField };
