/**
 * Payments with a saved card: the owner's approval (Touch ID in this process), the window it opens
 * on one shop's tab, and the rule for typing a card into a payment frame (VAULT_RESEARCH 6a).
 *
 * One approval covers one checkout: after Touch ID succeeds, Arden may type that card's fields
 * on that tab for 10 minutes, or until the tab leaves the shop's address, whichever is first.
 * Nothing here is reachable from the engine: an approval is made only from the main window, and
 * the engine's broker has no operation that opens one.
 */

const { cardTitle, isLoopbackHost, readAmount } = require("./vendor/std.cjs");

/** How long one approval lets Arden type the card on the shop's tab. */
const APPROVAL_WINDOW_MS = 10 * 60 * 1000;

/**
 * Payment companies whose card frames Arden types into without asking. Each entry is a frame's
 * origin, with where it was confirmed. A frame from any other address needs the owner's
 * "Give your card to …?" card first.
 */
const PAYMENT_FRAME_ORIGINS = new Set([
  // Stripe Elements. Stripe's own loader, @stripe/stripe-js 7.10.0, loads from
  // "https://js.stripe.com" and recognises its card frames ("__privateStripeFrame…") by that
  // origin (bundled in ~/src/refs/codex-desktop-26.1013/app/webview/assets/pure-*.js).
  "https://js.stripe.com"
]);

/**
 * An origin a card may be typed on: https, or plain http on this Mac (localhost, 127.0.0.1, ::1),
 * which browsers also treat as secure. Returns the origin, or undefined.
 * @param {unknown} value
 */
function secureOrigin(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.origin !== value) return undefined;
  if (url.protocol === "https:") return url.origin;
  return url.protocol === "http:" && isLoopbackHost(url.hostname) ? url.origin : undefined;
}

/**
 * @typedef {"number" | "expiry" | "security_code" | "name"} CardFieldName
 * @typedef {{ cardId: string, origin: string, expiresAt: number, place: string | undefined, allowedFrames: Set<string>, title: string, amount: string }} CardGrant
 * @typedef {{ canPrompt(): boolean, prompt(reason: string): Promise<void> }} TouchId
 * @typedef {"no_touch_id" | "no_card" | "tab" | "shop" | "amount" | "cancelled" | "no_approval" | "frame"} CardPaymentCode
 * @typedef {{ tab: import("./browser-manager.cjs").BrowserTab, guest: import("electron").WebContents, origin: string }} AgentTab
 */

/**
 * Whether a card field may be typed into the frame the focus is in. The facts come from the
 * frame's own private script world and from the browser, never from the shop's page.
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

/** The fields that are secret: the agent never sees them, so they go to one place only. */
const SECRET_FIELDS = new Set(["number", "security_code"]);

/**
 * Where the fields of a checkout may go (VAULT_RESEARCH 6a): the number and the security code to
 * one place, the shop's page or frames of one address; the expiry and the name on the card to that
 * place or to the approved shop's own page (they are not secret: the agent reads them in
 * vault_list). A frame of any other address gets none of them. Cybersource Microform needs this:
 * number and code in its frames, the expiry an ordinary field on the shop's page.
 * @param {CardGrant} grant the approval; its `place` is the number's and code's place once fixed
 * @param {{ field: CardFieldName, place: string }[]} fields
 * @returns {{ ok: true, place: string | undefined } | { ok: false }} the place of the number and code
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
 * The Touch ID the payments use: always the system's, except in a development run whose profile
 * main actually moved to a throwaway folder (`ephemeral-profile.cjs`), which may set
 * ARDEN_TOUCH_ID_STANDIN to "approve" or "deny" so the live check can answer the prompt. A
 * packaged app, the owner's own profile or a kept profile never gets the stand-in.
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
  if (throwaway && (answer === "approve" || answer === "deny")) {
    return {
      canPrompt: () => true,
      prompt: async (reason) => {
        log(`[arden vault] Touch ID stand-in (${answer}): ${reason}`);
        if (answer === "deny") throw new Error("Touch ID was cancelled");
      }
    };
  }
  return {
    canPrompt: () => process.platform === "darwin" && systemPreferences.canPromptTouchID(),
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
 *   checkFrame?: (tab: import("./browser-manager.cjs").BrowserTab, shop: string, frame: string) => Promise<boolean>,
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
  /** @type {WeakMap<import("electron").WebContents, CardGrant>} */
  const grants = new WeakMap();
  /** @type {WeakSet<import("electron").WebContents>} */
  const watched = new WeakSet();

  /** @param {import("electron").WebContents} guest */
  const watch = (guest) => {
    if (watched.has(guest)) return;
    watched.add(guest);
    // Leaving the shop ends the approval; a page of the same shop keeps it.
    guest.on("did-navigate", (_event, url) => {
      const grant = grants.get(guest);
      if (grant === undefined) return;
      const origin = URL.canParse(url) ? new URL(url).origin : "null";
      if (origin !== grant.origin) grants.delete(guest);
    });
  };

  /**
   * The owner pressed "Pay with Touch ID". Checks the card, the tab and the shop, prompts Touch ID
   * with the shop and the amount, and only then opens the window on that tab.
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
    if (amount === undefined || amount.kind !== "ok")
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
    // The tab may have moved while the prompt was up.
    const after = findTab(String(request.sessionId), String(request.tabRef));
    if (after === undefined || after.guest !== tab.guest || after.origin !== shop)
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

  /**
   * The approval open on this tab for this card, or undefined: none, another card, past its
   * 10 minutes, or the tab is not on the shop.
   * @param {import("electron").WebContents} guest @param {string} origin @param {string} cardId
   */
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
   * The owner pressed "Allow once" on "Give your card to pay.example.com?": that frame address may
   * get this card during the open approval only, and only when the focused card field of that
   * tab really is in a frame from that address placed directly in the shop's page.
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
    /** A card's number and security code, for the guarded fill in this process only. */
    resolveCard: (/** @type {string} */ id) => cards.resolve(id),
    /** Whether the pay card can offer "Pay with Touch ID". */
    canPay: () => touchId.canPrompt()
  });
}

module.exports = {
  APPROVAL_WINDOW_MS,
  CardPaymentError,
  createCardPayments,
  cardPlaces,
  frameDecision,
  touchIdFor
};
