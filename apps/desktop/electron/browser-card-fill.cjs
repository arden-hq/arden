const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { cardPlaces, frameDecision } = require("./vault-card-pay.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");
const {
  checkFocus,
  clickElement,
  elementOf,
  factsOf,
  frameOf,
  frameSession,
  nodeOf,
  topFrameId,
  typedIntoChecked
} = require("./browser-field-check.cjs");

/**
 * The guarded card fill, in two parts with the handover between them. First, while the agent's
 * connection is still there, Arden puts the focus on each card field and on the Pay button by the
 * agent's refs, checks each field (VAULT_RESEARCH 6a) and keeps it by the node id the browser
 * gives it; nothing is typed. Then the tab is handed over and the agent's connection is gone.
 * Last, with Arden's own debugger only, Arden finds each kept field again, checks it again, types
 * it and clicks Pay. Every fact it decides on is read in a private script world (the page cannot
 * fake it) or from the browser itself. Passwords never take this path.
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
    "The card number and security code must go to the same place, and the expiry and name only to that place or the shop's own page; a field here is somewhere else, so nothing was typed. Ask the user to pay with Take control.",
  moved:
    "The focus or the frame changed while Arden was about to type, so nothing was typed. Take a fresh snapshot.",
  user: "The user took control of this tab, so nothing was typed.",
  pay: "Arden could not put the focus on the Pay button by that ref, so nothing was typed. Target the shop's Pay button from a fresh snapshot.",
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
 * Arden's own debugger on the tab's page, attached if nothing holds it (after the handover the
 * agent's connection is gone, and with it the attachment it made).
 * @param {import("./browser-manager.cjs").BrowserTab} tab
 */
function ownDebugger(tab) {
  const contents = tab.guest;
  if (!contents || contents.isDestroyed()) return undefined;
  const debuggerApi = contents.debugger;
  try {
    if (!debuggerApi.isAttached()) debuggerApi.attach("1.3");
  } catch {
    return undefined;
  }
  return { contents, debuggerApi };
}

/**
 * Puts the browser tool on an element by the agent's ref (a click on a card field, a focus on the
 * Pay button), before the handover: the only use of the agent's connection in a checkout.
 * @param {import("./browser-tool-host.cjs").BrowserToolAdapter} adapter
 * @param {import("./browser-manager.cjs").BrowserTab} tab
 * @param {"click" | "focus"} command @param {string} nodeRef @param {AbortSignal | undefined} signal
 */
async function pointAt(adapter, tab, command, nodeRef, signal) {
  const reply = await adapter
    .execute(tab.id, command, [nodeRef], { signal, timeoutMs: 10_000 })
    .catch(() => undefined);
  const miss = targetMiss(reply);
  if (miss !== undefined) {
    throw new BrowserToolHostError(
      "browser_action_failed",
      `Nothing was typed: ${safeDetail(miss, "no element matched the target").slice(0, 600)} Take a fresh interactive snapshot.`
    );
  }
}

/**
 * A card field found by the agent's ref and checked under the 6a rule, kept by the node id the
 * browser gives it, so Arden alone can find it again after the handover.
 * @typedef {{ field: keyof typeof FIELD_KINDS, kind: string, place: string, frameId: string, node: number, placeholder?: unknown, maxLength?: unknown }} CardField
 * @typedef {{ frameId: string, node: number }} PayButton
 */

/**
 * Before the handover: puts the focus on each card field by its ref, checks it (6a: the shop, the
 * frame, the kind, where each field may go) and keeps it. Nothing is typed.
 * @param {{
 *   adapter: import("./browser-tool-host.cjs").BrowserToolAdapter,
 *   tab: import("./browser-manager.cjs").BrowserTab,
 *   shop: string,
 *   grant: import("./vault-card-pay.cjs").CardGrant,
 *   fields: { nodeRef: string, field: keyof typeof FIELD_KINDS }[],
 *   signal: AbortSignal | undefined,
 * }} input
 * @returns {Promise<CardField[]>}
 */
async function findCardFields({ adapter, tab, shop, grant, fields, signal }) {
  /** @type {CardField[]} */
  const found = [];
  for (const { nodeRef, field } of fields) {
    await pointAt(adapter, tab, "click", nodeRef, signal);
    const own = ownDebugger(tab);
    if (!own) throw refuse("unavailable");
    if (tab.ownership !== "agent") throw refuse("user");
    const located = await locateCardField(own.contents, own.debuggerApi, shop, grant.allowedFrames);
    if (located.kind === "refused") throw located.error;
    const facts = located.focus.facts;
    const kind = facts?.kind;
    if (facts?.field !== "input" || typeof kind !== "string" || !FIELD_KINDS[field].includes(kind))
      throw refuse("field");
    const node = await nodeOf(own.debuggerApi, located.session, located.focus.element);
    if (node === undefined) throw refuse("field");
    found.push({
      field,
      kind,
      place: located.place,
      frameId: located.frameId,
      node,
      placeholder: facts.placeholder,
      maxLength: facts.maxLength
    });
  }
  // Checked over every field before any is typed; the number's and code's place is then fixed.
  const places = cardPlaces(grant, found);
  if (!places.ok) throw refuse("place");
  if (places.place !== undefined) grant.place = places.place;
  return found;
}

/**
 * Before the handover: puts the focus on the Pay button by its ref and keeps it by node id.
 * Nothing is clicked.
 * @param {{ adapter: import("./browser-tool-host.cjs").BrowserToolAdapter, tab: import("./browser-manager.cjs").BrowserTab, payRef: string, signal: AbortSignal | undefined }} input
 * @returns {Promise<PayButton>}
 */
async function findPayButton({ adapter, tab, payRef, signal }) {
  await pointAt(adapter, tab, "focus", payRef, signal);
  const own = ownDebugger(tab);
  if (!own) throw refuse("unavailable");
  const focused = await focusedIn(own.contents, own.debuggerApi);
  const shown = focused?.focus.facts?.field;
  const node =
    focused === undefined || shown === undefined || shown === "none" || shown === "frame"
      ? undefined
      : await nodeOf(own.debuggerApi, focused.session, focused.focus.element);
  if (focused === undefined || node === undefined) throw refuse("pay");
  return { frameId: focused.frameId, node };
}

/**
 * After the handover, with Arden's own debugger only: a kept element found again by its node id,
 * in a fresh private world of its frame, or undefined when it is gone.
 * @param {import("./browser-manager.cjs").BrowserTab} tab @param {{ frameId: string, node: number }} kept
 */
async function findKept(tab, kept) {
  const own = ownDebugger(tab);
  if (!own) return undefined;
  const topFrame = await topFrameId(own.debuggerApi);
  if (topFrame === undefined) return undefined;
  const session =
    kept.frameId === topFrame
      ? undefined
      : await frameSession(own.contents, own.debuggerApi, kept.frameId);
  const element = await elementOf(own.debuggerApi, kept.frameId, session, kept.node);
  if (element === undefined) return undefined;
  return {
    own,
    session,
    element,
    /** Clicks it with the mouse, as a person would; false when a click would not land on it. */
    click: () =>
      clickElement(own.debuggerApi, {
        topFrame,
        frameId: kept.frameId,
        session,
        element,
        scale: tab.viewScale
      }).catch(() => false)
  };
}

/**
 * After the handover: types one kept card field, with Arden's own debugger only. The field must
 * still be there and still be the card field it was (read again in a private world), a mouse
 * click on it must give it the focus, and the 6a check runs again right before the text goes in.
 * @param {{
 *   tab: import("./browser-manager.cjs").BrowserTab,
 *   shop: string,
 *   pageOrigin: () => string,
 *   grant: import("./vault-card-pay.cjs").CardGrant,
 *   card: import("./vendor/std.cjs").CardDetails,
 *   kept: CardField,
 *   beforeTyping: () => Promise<void>,
 *   confirm: () => Promise<boolean>,
 *   left: () => boolean,
 *   onKeystroke: () => void,
 * }} input
 */
async function typeCardField({
  tab,
  shop,
  pageOrigin,
  grant,
  card,
  kept,
  beforeTyping,
  confirm,
  left,
  onKeystroke
}) {
  if (tab.ownership !== "agent") throw refuse("user");
  const found = await findKept(tab, kept);
  if (found === undefined) throw refuse("moved");
  const { own } = found;
  const facts = await factsOf(own.debuggerApi, found.session, found.element);
  if (facts?.field !== "input" || facts.kind !== kept.kind) throw refuse("moved");
  if (!(await found.click())) throw refuse("moved");
  /** The focus is on the kept field, in the same place, and 6a still holds there. */
  const stillThere = async () => {
    const located = await locateCardField(own.contents, own.debuggerApi, shop, grant.allowedFrames);
    if (
      located.kind !== "ok" ||
      located.frameId !== kept.frameId ||
      located.place !== kept.place ||
      located.focus.facts?.kind !== kept.kind ||
      (await nodeOf(own.debuggerApi, located.session, located.focus.element)) !== kept.node ||
      pageOrigin() !== shop
    )
      return undefined;
    return located;
  };
  if ((await stillThere()) === undefined) throw refuse("moved");
  if (!cardPlaces(grant, [kept]).ok) throw refuse("place");
  if (tab.ownership !== "agent") throw refuse("user");
  try {
    await beforeTyping();
  } catch {
    throw refuse("unavailable");
  }
  // The page may have moved focus or sent the frame elsewhere while the mark was planted: check
  // again, right before typing, that the same field in the same place has the focus.
  const again = await stillThere();
  if (again === undefined) throw refuse("moved");
  const text = typedFor(card, kept.field, kept);
  // The tab's page started to go elsewhere: not one more keystroke.
  if (left()) throw unconfirmed();
  onKeystroke();
  let typed = false;
  try {
    await own.debuggerApi.sendCommand("Input.insertText", { text }, again.session);
    typed = true;
  } catch {}
  // The text must have gone into the very element checked (a frame or script could take the
  // focus between the check and the typing), and the page must still be the one marked.
  const landed =
    typed &&
    (await typedIntoChecked(own.debuggerApi, again.session, again.focus.element, text, {
      movesOn: true
    }));
  if (!landed || !(await confirm())) throw unconfirmed();
}

/**
 * After the handover: clicks the kept Pay button, with Arden's own debugger only, when it is
 * still the same element and a click lands on it.
 * @param {import("./browser-manager.cjs").BrowserTab} tab @param {PayButton} pay
 * @param {() => boolean} left
 */
async function clickPay(tab, pay, left) {
  const found = await findKept(tab, pay);
  if (found === undefined || tab.ownership !== "agent" || left() || !(await found.click()))
    throw unconfirmed();
}

/**
 * Watches the tab's page from the handover to the Pay click: once its main frame starts to go to
 * another document (a link, a script, another tab that holds a handle on it), `left` is true for
 * good, and Arden types and clicks nothing more. Checked right before each keystroke and the click.
 * @param {import("electron").WebContents} guest
 */
function watchLeaving(guest) {
  let left = false;
  /** @param {{ isMainFrame?: boolean, isSameDocument?: boolean } | undefined} event @param {unknown[]} legacy */
  const onStart = (event, ...legacy) => {
    const mainFrame = event?.isMainFrame ?? legacy[2] === true;
    const sameDocument = event?.isSameDocument ?? legacy[1] === true;
    if (mainFrame && !sameDocument) left = true;
  };
  guest.on("did-start-navigation", onStart);
  return {
    left: () => left || guest.isDestroyed(),
    stop: () => void guest.off("did-start-navigation", onStart)
  };
}

/**
 * What a checkout that fails after the handover tells the agent, decided here for every case:
 * before any character of the card was sent, nothing was typed but the tab is the user's now;
 * once one was, the typing could not be confirmed. (Before the handover, each refusal says
 * nothing was typed and the tab is still the agent's.)
 * @param {boolean} started whether a character of the card was sent to the page
 */
const afterHandover = (started) =>
  started
    ? unconfirmed()
    : new BrowserToolHostError(
        "browser_action_failed",
        "Arden typed nothing of the card, but the tab now belongs to the user: Arden cannot read or use it any more. Ask the user to finish the payment in that tab, or open the checkout address in a new tab and ask with vault_pay again."
      );

const unconfirmed = () =>
  new BrowserToolHostError(
    "browser_action_outcome_unknown",
    "Arden started typing the card but could not confirm it. The tab now belongs to the user; ask them what it shows.",
    { outcomeUnknown: true }
  );

/**
 * What the focus is on: the top page's focused element, or, when that is a frame, the focused
 * element inside that frame (through its own session for a frame from another site).
 * @param {object} contents @param {import("./browser-field-check.cjs").Debugger} debuggerApi
 * @returns {Promise<{ top: import("./browser-field-check.cjs").Focus, focus: import("./browser-field-check.cjs").Focus, frameId: string, session: string | undefined } | undefined>}
 */
async function focusedIn(contents, debuggerApi) {
  const topFrame = await topFrameId(debuggerApi);
  if (topFrame === undefined) return undefined;
  const top = await checkFocus(debuggerApi, topFrame, undefined);
  if (top.facts?.field !== "frame")
    return { top, focus: top, frameId: topFrame, session: undefined };
  const frameId = await frameOf(debuggerApi, top.element);
  if (frameId === undefined) return undefined;
  const session = await frameSession(contents, debuggerApi, frameId);
  return { top, focus: await checkFocus(debuggerApi, frameId, session), frameId, session };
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
  const focused = await focusedIn(contents, debuggerApi);
  if (focused === undefined) return refused("field");
  const { top, focus, frameId, session } = focused;
  if (
    top.facts?.origin !== shop ||
    !Array.isArray(top.facts.ancestors) ||
    top.facts.ancestors.length !== 0
  )
    return refused("origin");
  if (top.facts.field !== "frame") return { kind: "ok", focus, place: shop, frameId, session };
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
    located.focus.facts?.field === "input" &&
    typeof located.focus.facts.kind === "string"
  );
}

module.exports = {
  afterHandover,
  watchLeaving,
  clickPay,
  expiryTyped,
  findCardFields,
  findPayButton,
  focusedCardFrameIs,
  parseCardCheckout,
  typeCardField
};
