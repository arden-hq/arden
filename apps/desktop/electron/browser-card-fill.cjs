const { BrowserToolHostError, safeDetail } = require("./browser-tool-errors.cjs");
const { targetMiss } = require("./browser-targets.cjs");
const { cardPlaces, frameDecision } = require("./vault-card-pay.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");
const { onLeavingPage } = require("./leaving-page.cjs");
const {
  FIELD_KIND,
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
 * @typedef {import("./browser-field-check.cjs").Debugger & Pick<import("electron").Debugger, "isAttached" | "attach">} CardDebugger
 * @typedef {Pick<import("electron").WebContents, "isDestroyed"> & { debugger: CardDebugger }} CardPage
 * @typedef {Pick<import("./browser-tab.cjs").BrowserTab, "id" | "ownership" | "viewScale"> & { guest: CardPage | null }} CardTab
 * @typedef {Pick<import("./browser-tool-host.cjs").BrowserToolAdapter, "execute">} CardAdapter
 */

const CARD_INPUT_KIND = Object.freeze({
  number: "number",
  exp: "exp",
  month: "month",
  year: "year",
  csc: "csc",
  name: "name"
});
/** @type {Readonly<Record<"number" | "expiry" | "security_code" | "name", readonly string[]>>} */
const FIELD_KINDS = Object.freeze({
  number: [CARD_INPUT_KIND.number],
  expiry: [CARD_INPUT_KIND.exp, CARD_INPUT_KIND.month, CARD_INPUT_KIND.year],
  security_code: [CARD_INPUT_KIND.csc],
  name: [CARD_INPUT_KIND.name]
});
const LOCATED_KIND = Object.freeze({ ok: "ok", refused: "refused" });

const CARD_ID = /^[0-9a-f]{24}$/;
/** @type {ReadonlySet<"number" | "expiry" | "security_code" | "name">} */
const CARD_FIELDS = new Set(["number", "expiry", "security_code", "name"]);

/** @typedef {{ type: "card_checkout", tabRef: string, profileRef: string, origin: string, expectedRevision: number, card: string, fields: { nodeRef: string, field: CardFill["field"] }[], payRef: string }} CardCheckout */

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
 * @param {{ month: number, year: number }} expiry
 * @param {{ kind: string, placeholder?: unknown, maxLength?: unknown }} field
 */
function expiryTyped(expiry, field) {
  const month = String(expiry.month).padStart(2, "0");
  const short = String(expiry.year % 100).padStart(2, "0");
  const placeholder = typeof field.placeholder === "string" ? field.placeholder : "";
  const maxLength = typeof field.maxLength === "number" ? field.maxLength : -1;
  if (field.kind === CARD_INPUT_KIND.month) return month;
  if (field.kind === CARD_INPUT_KIND.year)
    return maxLength === 4 || /yyyy/i.test(placeholder) ? String(expiry.year) : short;
  if (/yyyy/i.test(placeholder)) return `${month}/${expiry.year}`;
  return /\s\/\s/.test(placeholder) ? `${month} / ${short}` : `${month}/${short}`;
}

/**
 * @type {Readonly<Record<keyof typeof FIELD_KINDS, (card: import("./vendor/std.cjs").CardDetails, focused: { kind: string, placeholder?: unknown, maxLength?: unknown }) => string>>}
 */
const TYPED_FOR = Object.freeze({
  number: (card) => card.number,
  expiry: (card, focused) => expiryTyped(card.expiry, focused),
  security_code: (card) => card.securityCode,
  name: (card) => card.nameOnCard
});

/** @param {CardTab} tab */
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
 * @param {CardAdapter} adapter
 * @param {CardTab} tab
 * @param {"click" | "focus"} command @param {string} nodeRef @param {AbortSignal | undefined} signal
 */
async function pointAt(adapter, tab, command, nodeRef, signal) {
  let reply;
  try {
    reply = await adapter.execute(tab.id, command, [nodeRef], { signal, timeoutMs: 10_000 });
  } catch (cause) {
    throw new BrowserToolHostError(
      "browser_action_failed",
      `Nothing was typed: ${safeDetail(cause, "no element matched the target").slice(0, 600)} Take a fresh interactive snapshot.`
    );
  }
  const miss = targetMiss(reply);
  if (miss !== undefined) {
    throw new BrowserToolHostError(
      "browser_action_failed",
      `Nothing was typed: ${safeDetail(miss, "no element matched the target").slice(0, 600)} Take a fresh interactive snapshot.`
    );
  }
  if (!isRecord(reply) || reply.success !== true) {
    const detail = isRecord(reply) ? reply.error : undefined;
    throw new BrowserToolHostError(
      "browser_action_failed",
      `Nothing was typed: ${safeDetail(detail, "no element matched the target").slice(0, 600)} Take a fresh interactive snapshot.`
    );
  }
}

/**
 * @typedef {{ field: keyof typeof FIELD_KINDS, kind: string, place: string, frameId: string, node: number, placeholder?: unknown, maxLength?: unknown }} CardField
 * @typedef {{ frameId: string, node: number }} PayButton
 */

/**
 * @param {{
 *   adapter: CardAdapter,
 *   tab: CardTab,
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
    if (located.kind === LOCATED_KIND.refused) throw located.error;
    const facts = located.focus.facts;
    const kind = facts?.kind;
    if (
      facts?.field !== FIELD_KIND.input ||
      typeof kind !== "string" ||
      !FIELD_KINDS[field].includes(kind)
    )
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
  const places = cardPlaces(grant, found);
  if (!places.ok) throw refuse("place");
  if (places.place !== undefined) grant.place = places.place;
  return found;
}

/**
 * @param {{
 *   adapter: CardAdapter,
 *   tab: CardTab,
 *   shop: string,
 *   grant: import("./vault-card-pay.cjs").CardGrant,
 *   payRef: string,
 *   signal: AbortSignal | undefined,
 * }} input
 * @returns {Promise<PayButton>}
 */
async function findPayButton({ adapter, tab, shop, grant, payRef, signal }) {
  await pointAt(adapter, tab, "focus", payRef, signal);
  const own = ownDebugger(tab);
  if (!own) throw refuse("unavailable");
  if (tab.ownership !== "agent") throw refuse("user");
  const located = await locateCardField(own.contents, own.debuggerApi, shop, grant.allowedFrames);
  if (located.kind === LOCATED_KIND.refused) throw located.error;
  const shown = located.focus.facts?.field;
  const node =
    located.place !== shop || shown !== FIELD_KIND.other
      ? undefined
      : await nodeOf(own.debuggerApi, located.session, located.focus.element);
  if (node === undefined) throw refuse("pay");
  return { frameId: located.frameId, node };
}

/** @param {CardTab} tab @param {{ frameId: string, node: number }} kept */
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
 * @param {{
 *   tab: CardTab,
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
  if (facts?.field !== FIELD_KIND.input || facts.kind !== kept.kind) throw refuse("moved");
  if (!(await found.click())) throw refuse("moved");
  const stillThere = async () => {
    const located = await locateCardField(own.contents, own.debuggerApi, shop, grant.allowedFrames);
    if (
      located.kind !== LOCATED_KIND.ok ||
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
  const again = await stillThere();
  if (again === undefined) throw refuse("moved");
  const text = TYPED_FOR[kept.field](card, kept);
  if (left()) throw unconfirmed();
  onKeystroke();
  let typed = false;
  try {
    await own.debuggerApi.sendCommand("Input.insertText", { text }, again.session);
    typed = true;
  } catch {}
  const landed =
    typed &&
    (await typedIntoChecked(own.debuggerApi, again.session, again.focus.element, text, {
      movesOn: true
    }));
  if (!landed || !(await confirm())) throw unconfirmed();
}

/**
 * @param {CardTab} tab @param {PayButton} pay
 * @param {() => boolean} left
 */
async function clickPay(tab, pay, left) {
  const found = await findKept(tab, pay);
  if (found === undefined || tab.ownership !== "agent" || left() || !(await found.click()))
    throw unconfirmed();
}

/**
 * @param {Pick<CardPage, "isDestroyed"> & import("./leaving-page.cjs").LeavingPage} guest
 */
function watchLeaving(guest) {
  let left = false;
  const stop = onLeavingPage(guest, () => {
    left = true;
  });
  return { left: () => left || guest.isDestroyed(), stop };
}

/** @param {boolean} started */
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
 * @param {object} contents @param {import("./browser-field-check.cjs").Debugger} debuggerApi
 * @returns {Promise<{ top: import("./browser-field-check.cjs").Focus, focus: import("./browser-field-check.cjs").Focus, frameId: string, session: string | undefined } | undefined>}
 */
async function focusedIn(contents, debuggerApi) {
  const topFrame = await topFrameId(debuggerApi);
  if (topFrame === undefined) return undefined;
  const top = await checkFocus(debuggerApi, topFrame, undefined);
  if (top.facts?.field !== FIELD_KIND.frame)
    return { top, focus: top, frameId: topFrame, session: undefined };
  const frameId = await frameOf(debuggerApi, top.element);
  if (frameId === undefined) return undefined;
  const session = await frameSession(contents, debuggerApi, frameId);
  return { top, focus: await checkFocus(debuggerApi, frameId, session), frameId, session };
}

/**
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
    kind: LOCATED_KIND.refused,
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
  if (top.facts.field !== FIELD_KIND.frame)
    return { kind: LOCATED_KIND.ok, focus, place: shop, frameId, session };
  if (focus.facts?.field === FIELD_KIND.frame) return refused("nested");
  const decision = frameDecision({
    shop,
    frameOrigin: focus.facts?.origin,
    ancestors: focus.facts?.ancestors,
    allowed
  });
  if ("reason" in decision) {
    if (!("origin" in decision)) return refused(decision.reason);
    return {
      kind: LOCATED_KIND.refused,
      error: new BrowserToolHostError("browser_action_failed", unknownFrame(decision.origin)),
      frame: { origin: decision.origin, frameId }
    };
  }
  return { kind: LOCATED_KIND.ok, focus, place: decision.origin, frameId, session };
}

/**
 * @param {CardTab} tab
 * @param {string} shop
 * @param {string} frame
 */
async function focusedCardFrameIs(tab, shop, frame) {
  const contents = tab.guest;
  const debuggerApi = contents && !contents.isDestroyed() ? contents.debugger : null;
  if (!contents || !debuggerApi?.isAttached()) return false;
  const located = await locateCardField(contents, debuggerApi, shop, new Set([frame]));
  return (
    located.kind === LOCATED_KIND.ok &&
    located.place === frame &&
    located.focus.facts?.field === FIELD_KIND.input &&
    typeof located.focus.facts.kind === "string"
  );
}

module.exports = {
  afterHandover,
  watchLeaving,
  clickPay,
  findCardFields,
  findPayButton,
  focusedCardFrameIs,
  parseCardCheckout,
  typeCardField
};
