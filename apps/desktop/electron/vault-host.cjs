const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { secretRanges } = require("./site-secrets.cjs");
const { createKeyProxy } = require("./vault-key-proxy.cjs");

/** The shortest saved value the engine's scrub looks for. */
const MIN_SCRUBBED_LENGTH = 8;
const { createVaultKeys } = require("./vault-keys.cjs");
const { createVaultContacts } = require("./vault-contacts.cjs");
const { createVaultCards } = require("./vault-cards.cjs");
const { CardPaymentError, createCardPayments } = require("./vault-card-pay.cjs");
const { focusedCardFrameIs } = require("./browser-card-fill.cjs");
const { variableOf } = require("./vendor/std.cjs");

/**
 * A payment step's outcome for the card in the chat: what happened, or why nothing did, as a word
 * the card says in its own words. Anything else is a fault and stays an error.
 * @template {string} T
 * @param {() => Promise<T>} step
 * @returns {Promise<T | import("./vault-card-pay.cjs").CardPaymentCode>}
 */
async function answered(step) {
  try {
    return await step();
  } catch (cause) {
    if (cause instanceof CardPaymentError) return cause.code;
    throw cause;
  }
}

/** Without a Touch ID to prompt, no saved card can be used. */
/** @type {import("./vault-card-pay.cjs").TouchId} */
const NO_TOUCH_ID = {
  canPrompt: () => false,
  prompt: async () => {
    throw new Error("This Mac cannot ask for Touch ID");
  }
};

/**
 * The Vault's main-process side: the saved keys, their proxy, the Settings page's IPC, and what
 * the engine may ask over the credential broker. The engine gets names, addresses, user names,
 * fake values, contact details (not secret) and cards' safe fields; a key's value, a password, a
 * card number or a security code never crosses to it. Payments are approved here, with Touch ID,
 * from the main window only. The owner can see a key or a password they saved, in Settings, after
 * Touch ID (`showSaved`).
 * @param {{
 *   vault: import("./vault-keys.cjs").VaultKeyStorage,
 *   siteSecrets: ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>,
 *   tempDirectory: string,
 *   touchId?: import("./vault-card-pay.cjs").TouchId,
 *   findTab?: (sessionId: string, tabRef: string) => import("./vault-card-pay.cjs").AgentTab | undefined,
 * }} options
 */
function createVaultHost({
  vault,
  siteSecrets,
  tempDirectory,
  touchId = NO_TOUCH_ID,
  findTab = () => undefined
}) {
  const keys = createVaultKeys({ vault });
  const contacts = createVaultContacts({ vault });
  const cards = createVaultCards({ vault });
  const payments = createCardPayments({
    cards,
    touchId,
    findTab,
    checkFrame: focusedCardFrameIs
  });
  const proxy = createKeyProxy({
    keys,
    directory: path.join(tempDirectory, `arden-key-proxy-${process.pid}`)
  });

  /**
   * The agent's list: names, kinds, addresses and user names, never a key's value or a password;
   * contact details in full, since the agent types them into forms.
   */
  async function listVault() {
    const [savedKeys, passwords, savedContacts, savedCards] = await Promise.all([
      keys.list(),
      siteSecrets.list(),
      contacts.list(),
      cards.list()
    ]);
    return {
      keys: savedKeys.map((key) => ({
        id: key.id,
        name: key.name,
        variable: key.variable,
        addresses: key.addresses
      })),
      passwords: passwords.map((saved) => ({
        site: saved.origin,
        name: saved.name,
        ...(saved.userName === undefined ? {} : { userName: saved.userName })
      })),
      contacts: savedContacts.map(({ id: _id, savedAt: _savedAt, ...fields }) => fields),
      // Safe fields only; the billing address is named by its contact's name.
      cards: savedCards.map(({ savedAt: _savedAt, billingContactId, ...safe }) => {
        const billing = savedContacts.find((contact) => contact.id === billingContactId);
        return billing === undefined ? safe : { ...safe, billingName: billing.name };
      })
    };
  }

  /**
   * Fake values and proxy details for a run's keys, by variable name. The run names its keys by
   * id; an id with no saved key comes back in `missing`.
   * @param {{ runId: string, ids: string[], reach: "all" | "remote" }} request
   */
  async function keyEnvironment(request) {
    const session = await proxy.session(request);
    return {
      variables: Object.fromEntries(session.keys.map((key) => [variableOf(key.name), key.fake])),
      missing: session.missing,
      proxyUrl: session.proxyUrl,
      caFile: session.caFile,
      caBundleFile: session.caBundleFile
    };
  }

  /**
   * Where saved keys and passwords appear in a piece of command output, as [start, end) ranges,
   * so the engine can replace them before the agent reads it. Never the values themselves.
   * @param {string} text
   */
  async function findSecrets(text) {
    // Saved keys only, never site passwords: the model could print password guesses and see which
    // one comes back marked. A short value is left out for the same reason. (The browser's own
    // scrub of a password it just typed into a tab is not this one.)
    const values = (await keys.values()).filter((value) => value.length >= MIN_SCRUBBED_LENGTH);
    return { ranges: secretRanges(text, values) };
  }

  /**
   * A run ended (done, failed or cancelled): its proxy token and fakes stop working at once.
   * @param {string} runId
   */
  async function endKeySession(runId) {
    return { ended: proxy.end(runId) };
  }

  /**
   * The owner asked, in Settings, to see a key or a password they saved. Touch ID first, every
   * time, so only the person at this Mac gets it; the value goes to the main window and nowhere
   * else. The engine has no such operation.
   * @param {{ kind?: unknown, name?: unknown, origin?: unknown } | undefined} request
   * @returns {Promise<{ kind: "shown", value: string } | { kind: "missing" | "no-touch-id" | "cancelled" }>}
   */
  async function showSaved(request) {
    /** @type {{ read: () => Promise<string | undefined>, words: string } | undefined} */
    let what;
    if (request?.kind === "key")
      what = { read: () => keys.valueOf(request.name), words: "show a saved key" };
    else if (request?.kind === "password")
      what = {
        read: () => siteSecrets.valueOf({ origin: request.origin, name: request.name }),
        words: "show a saved password"
      };
    if (what === undefined || (await what.read()) === undefined) return { kind: "missing" };
    if (!touchId.canPrompt()) return { kind: "no-touch-id" };
    try {
      await touchId.prompt(what.words);
    } catch {
      return { kind: "cancelled" };
    }
    // Read again: it may have been deleted or replaced while the prompt was up.
    const value = await what.read();
    return value === undefined ? { kind: "missing" } : { kind: "shown", value };
  }

  /**
   * @param {import("electron").IpcMain} ipcMain
   * @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.vault>} trust
   */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.vault,
      {
        listKeys: () => keys.list(),
        saveKey: (_event, request) =>
          keys.save({
            name: request?.name,
            value: request?.value,
            addresses: request?.addresses,
            onlyNew: request?.onlyNew === true,
            fromCard: request?.fromCard === true
          }),
        deleteKey: (_event, name) => keys.remove(name),
        showSaved: (_event, request) => showSaved(request),
        listContacts: () => contacts.list(),
        saveContact: (_event, request) =>
          contacts.save({ id: request?.id, contact: request?.contact }),
        deleteContact: (_event, id) => contacts.remove(id),
        listCards: () => cards.list(),
        addCard: (_event, request) => cards.add(request),
        changeCard: (_event, request) => cards.change(request?.id, request?.change),
        deleteCard: (_event, id) => cards.remove(id),
        canPayWithCard: () => payments.canPay(),
        payWithCard: (_event, request) =>
          answered(() =>
            payments.approve({
              sessionId: request?.sessionId,
              tabRef: request?.tabRef,
              cardId: request?.cardId,
              shop: request?.shop,
              amount: request?.amount,
              currency: request?.currency
            })
          ),
        allowCardFrame: (_event, request) =>
          answered(() =>
            payments.allowFrame({
              sessionId: request?.sessionId,
              tabRef: request?.tabRef,
              cardId: request?.cardId,
              frame: request?.frame
            })
          )
      },
      trust
    );
  }

  return Object.freeze({
    keys,
    contacts,
    cards,
    payments,
    showSaved,
    registerIpc,
    /**
     * The credential vault the engine's broker serves, with the Vault's three operations.
     * @template {object} V
     * @param {V} base
     */
    brokerVault: (base) => ({
      ...base,
      listVault,
      keyEnvironment,
      findSecrets,
      endKeySession,
      // Not a broker operation: the server supervisor calls it when the engine process exits.
      endAllKeySessions: () => proxy.endAll()
    }),
    close: () => proxy.close()
  });
}

module.exports = { createVaultHost };
