const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { frameDecision, placeAllowed } = require("./vault-card-pay.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");
const {
  checkFocus,
  frameOf,
  frameSession,
  topFrameId,
  typedIntoChecked
} = require("./browser-field-check.cjs");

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

const CARD_ID = /^[0-9a-f]{24}$/;
/** @type {ReadonlySet<"number" | "expiry" | "security_code" | "name">} */
const CARD_FIELDS = new Set(["number", "expiry", "security_code", "name"]);

/**
 * The checkout with a saved card: the card fields to type, by refs from the snapshot taken before
 * the first card field, and the Pay button to click after them.
 * @typedef {{ type: "card_checkout", tabRef: string, profileRef: string, origin: string, expectedRevision: number, card: string, fields: { nodeRef: string, field: CardFill["field"] }[], payRef: string }} CardCheckout
 */

const NODE_REF = /^@e[1-9][0-9]{0,8}$/;

/**
 * @param {Record<string, unknown>} input
 * @param {{ tabRef: string, profileRef: string, origin: string, expectedRevision: number }} common
 * @returns {CardCheckout}
 */
function parseCardCheckout(input, common) {
  const fields = input.fields;
  const bad = () => new BrowserToolHostError("invalid_browser_request", "Invalid card checkout");
  if (typeof input.card !== "string" || !CARD_ID.test(input.card)) throw bad();
  if (typeof input.payRef !== "string" || !NODE_REF.test(input.payRef)) throw bad();
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 6) throw bad();
  return {
    type: "card_checkout",
    ...common,
    card: input.card,
    fields: fields.map((item) => {
      const entry = isRecord(item) && !Array.isArray(item) ? item : null;
      const field = entry?.field;
      if (
        !entry ||
        typeof entry.nodeRef !== "string" ||
        !NODE_REF.test(entry.nodeRef) ||
        typeof field !== "string" ||
        !isOneOf(CARD_FIELDS, field)
      )
        throw bad();
      return { nodeRef: entry.nodeRef, field };
    }),
    payRef: input.payRef
  };
}

/** @typedef {{ id: string, field: "number" | "expiry" | "security_code" | "name" }} CardFill */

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
  `The card field is in a frame from ${origin}, which is not a payment company Arden knows, so nothing was typed in any field. Ask the user with vault_allow_payment_frame (frame ${origin}), then call vault_checkout again.`;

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
 *   dryRun?: boolean,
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
  dryRun = false,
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
  const located = await locateCardField(contents, debuggerApi, shop, grant.allowedFrames);
  if (located.kind === "refused") throw located.error;
  const { focus, place, frameId, session } = located;
  const kind = focus.facts?.kind;
  if (
    focus.facts?.field !== "input" ||
    typeof kind !== "string" ||
    !FIELD_KINDS[field].includes(kind)
  )
    throw refuse("field");
  if (!placeAllowed(grant, field, place)) throw refuse("place");
  if (tab.ownership !== "agent") throw refuse("user");
  if (pageOrigin() !== shop) throw refuse("origin");
  // A dry run checks the field only: the checkout checks every field before it types any.
  if (dryRun) return { place };
  try {
    await beforeTyping();
  } catch {
    throw refuse("unavailable");
  }
  // The page may have moved focus or sent the frame elsewhere while the mark was planted: check
  // again, right before typing, that the same field in the same place has the focus.
  const again = await locateCardField(contents, debuggerApi, shop, grant.allowedFrames);
  if (
    again.kind !== "ok" ||
    again.frameId !== frameId ||
    again.place !== place ||
    again.focus.facts?.kind !== kind ||
    pageOrigin() !== shop
  )
    throw refuse("moved");
  // Recorded before typing, so a field whose typing cannot be confirmed still fixes the place.
  if (field !== "name" && grant.place === undefined) grant.place = place;
  const text = typedFor(card, field, { ...focus.facts, kind });
  let typed = false;
  try {
    await debuggerApi.sendCommand("Input.insertText", { text }, session);
    typed = true;
  } catch {
  } finally {
    // Marked whatever happened: a card may have reached the page.
    onTyped();
  }
  // The text must have gone into the very element checked (a frame or script could take the
  // focus between the check and the typing), and the page must still be the one marked.
  const landed = typed && (await typedIntoChecked(debuggerApi, session, again.focus.element, text));
  if (!landed || !(await confirm())) {
    throw new BrowserToolHostError(
      "browser_action_outcome_unknown",
      "Arden started typing the card but could not confirm it went into the card field. Take a fresh interactive snapshot; do not repeat it blindly.",
      { outcomeUnknown: true }
    );
  }
  return { place };
}

/**
 * Where the focused card field is: the shop's own page, or a frame placed directly in it that the
 * 6a rule lets have the card (a payment company on the list, or one the owner allowed once).
 * @param {object} contents
 * @param {import("./browser-field-check.cjs").Debugger} debuggerApi
 * @param {string} shop
 * @param {ReadonlySet<string>} allowed
 * @returns {Promise<
 *   | { kind: "ok", focus: import("./browser-field-check.cjs").Focus, place: string, frameId: string, session: string | undefined }
 *   | { kind: "refused", error: InstanceType<typeof BrowserToolHostError>, frame?: { origin: string, frameId: string } }
 * >}
 */
async function locateCardField(contents, debuggerApi, shop, allowed) {
  const refused = (/** @type {keyof typeof CARD_REFUSALS} */ reason) => ({
    kind: /** @type {const} */ ("refused"),
    error: refuse(reason)
  });
  const topFrame = await topFrameId(debuggerApi);
  if (topFrame === undefined) return refused("unavailable");
  const top = await checkFocus(debuggerApi, topFrame, undefined);
  if (
    top.facts?.origin !== shop ||
    !Array.isArray(top.facts.ancestors) ||
    top.facts.ancestors.length !== 0
  )
    return refused("origin");
  if (top.facts.field !== "frame")
    return { kind: "ok", focus: top, place: shop, frameId: topFrame, session: undefined };
  const frameId = await frameOf(debuggerApi, top.element);
  if (frameId === undefined) return refused("field");
  const session = await frameSession(contents, debuggerApi, frameId);
  const focus = await checkFocus(debuggerApi, frameId, session);
  if (focus.facts?.field === "frame") return refused("nested");
  const decision = frameDecision({
    shop,
    frameOrigin: focus.facts?.origin,
    ancestors: focus.facts?.ancestors,
    allowed
  });
  if (decision.kind === "refused") {
    if (decision.reason !== "unknown") return refused(decision.reason);
    return {
      kind: "refused",
      error: new BrowserToolHostError("browser_action_failed", unknownFrame(decision.origin)),
      frame: { origin: decision.origin, frameId }
    };
  }
  return { kind: "ok", focus, place: decision.origin, frameId, session };
}

/**
 * Whether the focused field of the tab is a card field in a frame from `frame`, placed directly
 * in the shop's page: what the "Give your card to …?" card says, checked before it is raised and
 * again when the owner allows it.
 * @param {import("./browser-manager.cjs").BrowserTab} tab
 * @param {string} shop
 * @param {string} frame
 */
async function focusedCardFrameIs(tab, shop, frame) {
  const contents = tab.guest;
  const debuggerApi = contents && !contents.isDestroyed() ? contents.debugger : null;
  if (!contents || !debuggerApi?.isAttached()) return false;
  const located = await locateCardField(contents, debuggerApi, shop, new Set([frame]));
  return (
    located.kind === "ok" &&
    located.place === frame &&
    located.frameId !== undefined &&
    located.focus.facts?.field === "input" &&
    typeof located.focus.facts.kind === "string"
  );
}

module.exports = {
  expiryTyped,
  focusedCardFrameIs,
  parseCardCheckout,
  typeCardField
};
