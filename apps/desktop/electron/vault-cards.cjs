const crypto = require("node:crypto");
const { cardSafeFields, expiryCurrent, readCard, readCardChange } = require("./vendor/std.cjs");

/**
 * The vault document that holds payment cards. The number and the security code are stored here,
 * encrypted with the rest of the vault, and never leave the main process: the engine's broker may
 * not read or write the document, `list` returns the safe fields only, and only the guarded card
 * fill reads a value (`resolve`).
 */
const VAULT_CARDS_DOCUMENT_KEY = "vault-cards";
const TARGET = Object.freeze({ documentKey: VAULT_CARDS_DOCUMENT_KEY, binding: "vault-cards.v1" });
const FORMAT_VERSION = 1;
const CARD_ID = /^[0-9a-f]{24}$/;
const MAX_CARDS = 32;

class VaultCardError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "VaultCardError";
  }
}

/**
 * @typedef {import("./vendor/std.cjs").CardDetails} CardDetails
 * @typedef {{ id: string, card: CardDetails, savedAt: string }} VaultCard
 * @typedef {import("./vendor/std.cjs").CardSafeFields & { id: string, savedAt: string }} VaultCardEntry
 * @typedef {import("./vault-keys.cjs").VaultKeyStorage} VaultCardStorage
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const UNREADABLE = "Saved cards could not be read";

/** @param {unknown} document @returns {VaultCard[]} */
function parseDocument(document) {
  if (document === null) return [];
  if (
    !isRecord(document) ||
    document.version !== FORMAT_VERSION ||
    !Array.isArray(document.cards) ||
    document.cards.length > MAX_CARDS
  )
    throw new VaultCardError(UNREADABLE);
  return document.cards.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.card) || !isRecord(entry.card.expiry))
      throw new VaultCardError(UNREADABLE);
    const { id, savedAt, card } = entry;
    const stored = /** @type {Record<string, unknown> & { expiry: Record<string, unknown> }} */ (
      card
    );
    const { month, year } = stored.expiry;
    if (
      !Number.isInteger(month) ||
      !Number.isInteger(year) ||
      Object.keys(stored.expiry).length !== 2 ||
      Number(year) < 2000 ||
      Number(year) > 2200
    )
      throw new VaultCardError(UNREADABLE);
    // Read with the rules of a new card as of its own expiry month: a saved card may run out.
    const read = readCard(
      {
        number: stored.number,
        expiry: `${month}/${year}`,
        securityCode: stored.securityCode,
        nameOnCard: stored.nameOnCard,
        billingContactId: stored.billingContactId
      },
      new Date(Number(year), Number(month) - 1, 1)
    );
    if (
      read.kind !== "ok" ||
      Object.keys(stored).some(
        (field) =>
          !["number", "expiry", "securityCode", "nameOnCard", "billingContactId"].includes(field)
      ) ||
      read.card.number !== stored.number ||
      read.card.nameOnCard !== stored.nameOnCard ||
      typeof id !== "string" ||
      !CARD_ID.test(id) ||
      typeof savedAt !== "string" ||
      Number.isNaN(Date.parse(savedAt))
    )
      throw new VaultCardError(UNREADABLE);
    return { id, card: read.card, savedAt };
  });
}

/** @param {VaultCard} saved @returns {VaultCardEntry} */
const entryOf = (saved) => ({
  id: saved.id,
  ...cardSafeFields(saved.card),
  savedAt: saved.savedAt
});

/**
 * Payment cards: added from the Vault page only, edited without the number or the security code,
 * listed by their safe fields.
 * @param {{ vault: VaultCardStorage, now?: () => Date, newId?: () => string }} options
 */
function createVaultCards({
  vault,
  now = () => new Date(),
  newId = () => crypto.randomBytes(12).toString("hex")
}) {
  if (
    !vault ||
    typeof vault.readDocument !== "function" ||
    typeof vault.writeDocument !== "function"
  )
    throw new TypeError("A credential vault is required");
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();

  /** @template T @param {() => Promise<T>} operation @returns {Promise<T>} */
  function exclusive(operation) {
    const run = tail.then(operation, operation);
    tail = run.catch(() => {});
    return run;
  }

  const read = async () => parseDocument(await vault.readDocument(TARGET));
  /** @param {VaultCard[]} cards */
  const write = (cards) => vault.writeDocument(TARGET, { version: FORMAT_VERSION, cards });

  /**
   * Adds a card. A number already saved is not added again: the answer is "exists".
   * @param {unknown} input
   * @returns {Promise<"saved" | "exists">}
   */
  async function add(input) {
    const checked = readCard(isRecord(input) ? input : {}, now());
    if (checked.kind !== "ok")
      throw new VaultCardError(`Card refused: ${Object.keys(checked.issues).join(", ")}`);
    return exclusive(async () => {
      const cards = await read();
      if (cards.some((saved) => saved.card.number === checked.card.number)) return "exists";
      if (cards.length >= MAX_CARDS)
        throw new VaultCardError(`Arden keeps at most ${MAX_CARDS} cards`);
      await write([...cards, { id: newId(), card: checked.card, savedAt: now().toISOString() }]);
      return /** @type {const} */ ("saved");
    });
  }

  /**
   * Changes a saved card's expiry, name on card and billing address. The number and the security
   * code stay as saved.
   * @param {unknown} id @param {unknown} input
   * @returns {Promise<"saved">}
   */
  async function change(id, input) {
    if (typeof id !== "string" || !CARD_ID.test(id))
      throw new VaultCardError("There is no saved card to change");
    const checked = readCardChange(isRecord(input) ? input : {}, now());
    if (checked.kind !== "ok")
      throw new VaultCardError(`Card refused: ${Object.keys(checked.issues).join(", ")}`);
    return exclusive(async () => {
      const cards = await read();
      const current = cards.find((saved) => saved.id === id);
      if (current === undefined) throw new VaultCardError("There is no saved card to change");
      const { billingContactId: _old, ...kept } = current.card;
      /** @type {VaultCard} */
      const next = {
        id,
        card: { ...kept, ...checked.change },
        savedAt: now().toISOString()
      };
      await write(cards.map((saved) => (saved === current ? next : saved)));
      return /** @type {const} */ ("saved");
    });
  }

  /** @returns {Promise<VaultCardEntry[]>} */
  function list() {
    return exclusive(async () => (await read()).map(entryOf));
  }

  /**
   * One card's number and security code, for the guarded fill only. An expired card is not given.
   * @param {unknown} id
   * @returns {Promise<{ entry: VaultCardEntry, card: CardDetails } | undefined>}
   */
  function resolve(id) {
    if (typeof id !== "string" || !CARD_ID.test(id)) return Promise.resolve(undefined);
    return exclusive(async () => {
      const saved = (await read()).find((item) => item.id === id);
      if (saved === undefined || !expiryCurrent(saved.card.expiry, now())) return undefined;
      return { entry: entryOf(saved), card: saved.card };
    });
  }

  /** @param {unknown} id @returns {Promise<boolean>} */
  function remove(id) {
    if (typeof id !== "string" || !CARD_ID.test(id)) return Promise.resolve(false);
    return exclusive(async () => {
      const cards = await read();
      const kept = cards.filter((saved) => saved.id !== id);
      if (kept.length === cards.length) return false;
      await write(kept);
      return true;
    });
  }

  return Object.freeze({ add, change, list, resolve, remove });
}

module.exports = { VAULT_CARDS_DOCUMENT_KEY, createVaultCards };
