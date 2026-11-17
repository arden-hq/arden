const path = require("node:path");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { secretRanges } = require("./site-secrets.cjs");
const { createKeyProxy } = require("./vault-key-proxy.cjs");

/** The shortest saved value the engine's scrub looks for. */
const MIN_SCRUBBED_LENGTH = 8;
const { createVaultKeys } = require("./vault-keys.cjs");
const { createVaultContacts } = require("./vault-contacts.cjs");
const { variableOf } = require("./vendor/std.cjs");

/**
 * The Vault's main-process side: the saved keys, their proxy, the Settings page's IPC, and what
 * the engine may ask over the credential broker. The engine gets names, addresses, user names,
 * fake values and contact details (not secret); a key's value or a password never crosses to it.
 * @param {{
 *   vault: import("./vault-keys.cjs").VaultKeyStorage,
 *   siteSecrets: ReturnType<typeof import("./site-secrets.cjs").createSiteSecrets>,
 *   tempDirectory: string,
 * }} options
 */
function createVaultHost({ vault, siteSecrets, tempDirectory }) {
  const keys = createVaultKeys({ vault });
  const contacts = createVaultContacts({ vault });
  const proxy = createKeyProxy({
    keys,
    directory: path.join(tempDirectory, `arden-key-proxy-${process.pid}`)
  });

  /**
   * The agent's list: names, kinds, addresses and user names, never a key's value or a password;
   * contact details in full, since the agent types them into forms.
   */
  async function listVault() {
    const [savedKeys, passwords, savedContacts] = await Promise.all([
      keys.list(),
      siteSecrets.list(),
      contacts.list()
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
      contacts: savedContacts.map(({ id: _id, savedAt: _savedAt, ...fields }) => fields)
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
        listContacts: () => contacts.list(),
        saveContact: (_event, request) =>
          contacts.save({ id: request?.id, contact: request?.contact }),
        deleteContact: (_event, id) => contacts.remove(id)
      },
      trust
    );
  }

  return Object.freeze({
    keys,
    contacts,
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
