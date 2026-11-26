const { cardTitle, isLoopbackHost, readAmount } = require("./vendor/std.cjs");
const { URL_PROTOCOL } = require("./http-values.cjs");
const { isStdReadOk } = require("./std-values.cjs");

const TOUCH_ID_STANDIN = Object.freeze({ approve: "approve", deny: "deny" });

const APPROVAL_WINDOW_MS = 10 * 60 * 1000;

const STRIPE_ELEMENTS_FRAME_ORIGIN = "https://js.stripe.com";
const PAYMENT_FRAME_ORIGINS = new Set([STRIPE_ELEMENTS_FRAME_ORIGIN]);

/** @param {unknown} value */
function secureOrigin(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.origin !== value) return undefined;
  if (url.protocol === URL_PROTOCOL.https) return url.origin;
  return url.protocol === URL_PROTOCOL.http && isLoopbackHost(url.hostname)
    ? url.origin
    : undefined;
}

/**
 * @typedef {"number" | "expiry" | "security_code" | "name"} CardFieldName
 * @typedef {{ cardId: string, origin: string, expiresAt: number, place: string | undefined, allowedFrames: Set<string>, title: string, amount: string }} CardGrant
 * @typedef {{ canPrompt(): boolean, prompt(reason: string): Promise<void> }} TouchId
 * @typedef {"no_touch_id" | "no_card" | "tab" | "shop" | "amount" | "cancelled" | "no_approval" | "frame"} CardPaymentCode
 * @typedef {{ on(event: "did-navigate", listener: (event: unknown, url: string) => void): void }} PaymentPage
 * @typedef {{ tab: import("./browser-card-fill.cjs").CardTab, guest: PaymentPage, origin: string }} AgentTab
 */

/**
 * @param {{
 *   shop: string,
 *   frameOrigin: unknown,
 *   ancestors: unknown,
 *   allowed: ReadonlySet<string>,
 * }} input
 * @returns {{ kind: "ok", origin: string } | { kind: "refused", reason: "not_secure" | "not_direct" } | { kind: "refused", reason: "unknown", origin: string }}
 */
function frameDecision({ shop, frameOrigin, ancestors, allowed }) {
  const origin = secureOrigin(frameOrigin);
  if (origin === undefined) return { kind: "refused", reason: "not_secure" };
  if (!Array.isArray(ancestors) || ancestors.length !== 1 || ancestors[0] !== shop)
    return { kind: "refused", reason: "not_direct" };
  if (!PAYMENT_FRAME_ORIGINS.has(origin) && !allowed.has(origin))
    return { kind: "refused", reason: "unknown", origin };
  return { kind: "ok", origin };
}

const SECRET_FIELDS = new Set(["number", "security_code"]);

/**
 * @param {CardGrant} grant
 * @param {{ field: CardFieldName, place: string }[]} fields
 * @returns {{ ok: true, place: string | undefined } | { ok: false }}
 */
function cardPlaces(grant, fields) {
  const secret = new Set([
    ...(grant.place === undefined ? [] : [grant.place]),
    ...fields.filter((item) => SECRET_FIELDS.has(item.field)).map((item) => item.place)
  ]);
  if (secret.size > 1) return { ok: false };
  const [place] = secret;
  return fields.every(
    (item) => SECRET_FIELDS.has(item.field) || item.place === grant.origin || item.place === place
  )
    ? { ok: true, place }
    : { ok: false };
}

/**
 * @param {{
 *   systemPreferences: Pick<import("electron").SystemPreferences, "canPromptTouchID" | "promptTouchID">,
 *   throwaway: boolean,
 *   env: Record<string, string | undefined>,
 *   log?: (line: string) => void,
 * }} options
 * @returns {TouchId}
 */
function touchIdFor({ systemPreferences, throwaway, env, log = () => {} }) {
  const answer = env.ARDEN_TOUCH_ID_STANDIN;
  if (throwaway && (answer === TOUCH_ID_STANDIN.approve || answer === TOUCH_ID_STANDIN.deny)) {
    return {
      canPrompt: () => true,
      prompt: async (reason) => {
        log(`[arden vault] Touch ID stand-in (${answer}): ${reason}`);
        if (answer === TOUCH_ID_STANDIN.deny) throw new Error("Touch ID was cancelled");
      }
    };
  }
  return {
    canPrompt: () => systemPreferences.canPromptTouchID(),
    prompt: (reason) => systemPreferences.promptTouchID(reason)
  };
}

class CardPaymentError extends Error {
  /** @param {CardPaymentCode} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "CardPaymentError";
    this.code = code;
  }
}

/**
 * @param {{
 *   cards: Pick<ReturnType<typeof import("./vault-cards.cjs").createVaultCards>, "list" | "resolve">,
 *   touchId: TouchId,
 *   findTab: (sessionId: string, tabRef: string) => AgentTab | undefined,
 *   checkFrame?: (tab: import("./browser-card-fill.cjs").CardTab, shop: string, frame: string) => Promise<boolean>,
 *   now?: () => number,
 * }} options
 */
function createCardPayments({
  cards,
  touchId,
  findTab,
  checkFrame = async () => false,
  now = Date.now
}) {
  /** @type {WeakMap<object, CardGrant>} */
  const grants = new WeakMap();
  /** @type {WeakSet<PaymentPage>} */
  const watched = new WeakSet();

  /** @param {PaymentPage} guest */
  const watch = (guest) => {
    if (watched.has(guest)) return;
    watched.add(guest);
    guest.on("did-navigate", (_event, url) => {
      const grant = grants.get(guest);
      if (grant === undefined) return;
      const origin = URL.canParse(url) ? new URL(url).origin : "null";
      if (origin !== grant.origin) grants.delete(guest);
    });
  };

  /**
   * @param {{ sessionId: unknown, tabRef: unknown, cardId: unknown, shop: unknown, amount: unknown, currency: unknown }} request
   * @returns {Promise<"approved">}
   */
  async function approve(request) {
    if (!touchId.canPrompt())
      throw new CardPaymentError("no_touch_id", "This Mac cannot ask for Touch ID");
    const shop = secureOrigin(request.shop);
    if (shop === undefined) throw new CardPaymentError("shop", "The shop's address is not https");
    const amount =
      typeof request.amount === "string" && typeof request.currency === "string"
        ? readAmount(request.amount, request.currency)
        : undefined;
    if (amount === undefined || !isStdReadOk(amount))
      throw new CardPaymentError("amount", "The amount is not readable");
    const card = (await cards.list()).find((saved) => saved.id === request.cardId);
    if (card === undefined) throw new CardPaymentError("no_card", "That card is not saved");
    const tab =
      typeof request.sessionId === "string" && typeof request.tabRef === "string"
        ? findTab(request.sessionId, request.tabRef)
        : undefined;
    if (tab === undefined) throw new CardPaymentError("tab", "The tab is gone");
    if (tab.origin !== shop) throw new CardPaymentError("shop", "The tab is not on that shop");
    const site = new URL(shop).host;
    try {
      await touchId.prompt(`pay ${amount.text} at ${site}, the amount Arden read on the page`);
    } catch {
      throw new CardPaymentError("cancelled", "Touch ID did not confirm");
    }
    const tabAfterPrompt = findTab(String(request.sessionId), String(request.tabRef));
    if (
      tabAfterPrompt === undefined ||
      tabAfterPrompt.guest !== tab.guest ||
      tabAfterPrompt.origin !== shop
    )
      throw new CardPaymentError("shop", "The tab left the shop");
    watch(tab.guest);
    grants.set(tab.guest, {
      cardId: card.id,
      origin: shop,
      expiresAt: now() + APPROVAL_WINDOW_MS,
      place: undefined,
      allowedFrames: new Set(),
      title: cardTitle(card),
      amount: amount.text
    });
    return "approved";
  }

  /** @param {object} guest @param {string} origin @param {string} cardId */
  function grantFor(guest, origin, cardId) {
    const grant = grants.get(guest);
    if (grant === undefined) return undefined;
    if (now() >= grant.expiresAt || origin !== grant.origin) {
      grants.delete(guest);
      return undefined;
    }
    return grant.cardId === cardId ? grant : undefined;
  }

  /**
   * @param {{ sessionId: unknown, tabRef: unknown, cardId: unknown, frame: unknown }} request
   * @returns {Promise<"allowed">}
   */
  async function allowFrame(request) {
    const frame = secureOrigin(request.frame);
    if (frame === undefined) throw new CardPaymentError("shop", "The frame's address is not https");
    const tab =
      typeof request.sessionId === "string" && typeof request.tabRef === "string"
        ? findTab(request.sessionId, request.tabRef)
        : undefined;
    if (tab === undefined) throw new CardPaymentError("tab", "The tab is gone");
    const grant =
      typeof request.cardId === "string"
        ? grantFor(tab.guest, tab.origin, request.cardId)
        : undefined;
    if (grant === undefined)
      throw new CardPaymentError("no_approval", "No payment with this card is open on that tab");
    if (!(await checkFrame(tab.tab, grant.origin, frame).catch(() => false)))
      throw new CardPaymentError("frame", "The card field is not in a frame from that address");
    grant.allowedFrames.add(frame);
    return "allowed";
  }

  return Object.freeze({
    approve,
    allowFrame,
    grantFor,
    resolveCard: (/** @type {string} */ id) => cards.resolve(id),
    canPay: () => touchId.canPrompt()
  });
}

module.exports = {
  CardPaymentError,
  createCardPayments,
  cardPlaces,
  frameDecision,
  touchIdFor
};
