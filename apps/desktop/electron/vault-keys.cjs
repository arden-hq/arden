const crypto = require("node:crypto");
const { fitsCard, keyName, storedAddresses, variableOf } = require("./vendor/std.cjs");

/** The vault document that holds the keys. The engine's broker may never read or write it. */
const VAULT_KEYS_DOCUMENT_KEY = "vault-keys";
const TARGET = Object.freeze({ documentKey: VAULT_KEYS_DOCUMENT_KEY, binding: "vault-keys.v1" });
const FORMAT_VERSION = 1;
const KEY_ID = /^[0-9a-f]{24}$/;
const MAX_KEYS = 64;
const MIN_VALUE_LENGTH = 8;
const MAX_VALUE_LENGTH = 8_192;

class VaultKeyError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "VaultKeyError";
  }
}

/**
 * @typedef {{ id: string, name: string, value: string, addresses: string[], savedAt: string }} VaultKey
 *   `id` is new each time a key is added and kept while it is edited, so a rule that allows "this
 *   key" (the engine keys it by id) does not carry over to a new key given an old one's name.
 * @typedef {{ id: string, name: string, variable: string, addresses: string[], savedAt: string }} VaultKeyEntry
 * @typedef {{
 *   readDocument(target: { documentKey: string, binding: string }): Promise<unknown>,
 *   writeDocument(target: { documentKey: string, binding: string }, value: unknown): Promise<void>,
 * }} VaultKeyStorage
 */

/**
 * A key's value: printable ASCII without spaces, 8 to 8,192 characters. A key goes into a request
 * header, so a line break or a control character in it is refused rather than sent.
 * @param {unknown} value
 */
function keyValue(value) {
  return typeof value === "string" &&
    value.length >= MIN_VALUE_LENGTH &&
    value.length <= MAX_VALUE_LENGTH &&
    /^[\x21-\x7e]+$/.test(value)
    ? value
    : undefined;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} document @returns {VaultKey[]} */
function parseDocument(document) {
  if (document === null) return [];
  if (
    !isRecord(document) ||
    document.version !== FORMAT_VERSION ||
    !Array.isArray(document.keys) ||
    document.keys.length > MAX_KEYS
  )
    throw new VaultKeyError("Saved keys could not be read");
  const keys = document.keys.map((entry) => {
    const name = isRecord(entry) ? keyName(entry.name) : undefined;
    const value = isRecord(entry) ? keyValue(entry.value) : undefined;
    const addresses = isRecord(entry) ? storedAddresses(entry.addresses) : undefined;
    const id =
      isRecord(entry) && typeof entry.id === "string" && KEY_ID.test(entry.id)
        ? entry.id
        : undefined;
    const savedAt =
      isRecord(entry) &&
      typeof entry.savedAt === "string" &&
      !Number.isNaN(Date.parse(entry.savedAt))
        ? entry.savedAt
        : undefined;
    if (
      !isRecord(entry) ||
      name === undefined ||
      name !== entry.name ||
      value === undefined ||
      addresses === undefined ||
      savedAt === undefined ||
      id === undefined
    )
      throw new VaultKeyError("Saved keys could not be read");
    return { id, name, value, addresses, savedAt };
  });
  const variables = keys.map((key) => variableOf(key.name));
  if (new Set(variables).size !== variables.length)
    throw new VaultKeyError("Saved keys could not be read");
  return keys;
}

/**
 * API keys the agent's commands may use without reading them. They live in the main process's
 * encrypted vault beside the saved passwords; `list` returns names and addresses only, and only
 * the key proxy (`values`, `resolve`), the output scrub (`values`) and the owner's own look at a
 * key in Settings (`valueOf`, after Touch ID) read a value.
 * @param {{ vault: VaultKeyStorage, now?: () => Date, newId?: () => string }} options
 */
function createVaultKeys({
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
  /** @param {VaultKey[]} keys */
  const write = (keys) => vault.writeDocument(TARGET, { version: FORMAT_VERSION, keys });

  /**
   * Adds a key, or changes a saved one. A name whose variable another key has is "exists" when
   * adding (`onlyNew`), so adding never replaces. Changing keeps the value when none is given.
   * With `fromCard` (the chat's add-a-key card, pre-filled by the agent) the addresses are held to
   * the card's limit: at most 3, each at most 80 characters, so none can hide in a long field.
   * @param {{ name: unknown, value?: unknown, addresses: unknown, onlyNew?: unknown, fromCard?: unknown }} input
   * @returns {Promise<"saved" | "exists">}
   */
  async function save(input) {
    const name = keyName(input?.name);
    const keepsValue = input?.value === undefined;
    const value = keepsValue ? undefined : keyValue(input?.value);
    const addresses = storedAddresses(input?.addresses);
    if (name === undefined)
      throw new VaultKeyError("A key's name is 1 line of up to 64 characters");
    if (!keepsValue && value === undefined)
      throw new VaultKeyError(
        `A key is ${MIN_VALUE_LENGTH} to ${MAX_VALUE_LENGTH} characters, without spaces`
      );
    if (addresses === undefined) throw new VaultKeyError("A key needs 1 to 16 addresses");
    if (input?.fromCard === true && !fitsCard(addresses))
      throw new VaultKeyError("A key added from a chat card goes to at most 3 short addresses");
    const variable = variableOf(name);
    return exclusive(async () => {
      const keys = await read();
      const current = keys.find((key) => variableOf(key.name) === variable);
      if (current !== undefined && input?.onlyNew === true) return "exists";
      if (current !== undefined && current.name !== name) return "exists";
      if (current === undefined && value === undefined)
        throw new VaultKeyError("There is no saved key to change");
      if (current === undefined && keys.length >= MAX_KEYS)
        throw new VaultKeyError(`Arden keeps at most ${MAX_KEYS} keys`);
      const next =
        value === undefined && current !== undefined
          ? { id: current.id, name, value: current.value, addresses, savedAt: current.savedAt }
          : {
              id: current?.id ?? newId(),
              name,
              value: /** @type {string} */ (value),
              addresses,
              savedAt: now().toISOString()
            };
      await write(
        current === undefined ? [...keys, next] : keys.map((key) => (key === current ? next : key))
      );
      return "saved";
    });
  }

  /** @returns {Promise<VaultKeyEntry[]>} */
  function list() {
    return exclusive(async () =>
      (await read()).map((key) => ({
        id: key.id,
        name: key.name,
        variable: variableOf(key.name),
        addresses: [...key.addresses],
        savedAt: key.savedAt
      }))
    );
  }

  /** @param {unknown} name @returns {Promise<boolean>} */
  function remove(name) {
    const wanted = keyName(name);
    if (wanted === undefined) return Promise.resolve(false);
    return exclusive(async () => {
      const keys = await read();
      const kept = keys.filter((key) => key.name !== wanted);
      if (kept.length === keys.length) return false;
      await write(kept);
      return true;
    });
  }

  /**
   * The saved keys with these ids, values included. Main process only: the key proxy. By id, so
   * a key deleted and added again under its name is not the key a run was allowed.
   * @param {readonly string[]} ids
   * @returns {Promise<VaultKey[]>}
   */
  function resolve(ids) {
    return exclusive(async () => (await read()).filter((key) => ids.includes(key.id)));
  }

  /** Every saved value, for the output scrub. @returns {Promise<string[]>} */
  function values() {
    return exclusive(async () => (await read()).map((key) => key.value));
  }

  /**
   * One saved key's value, by name. Main process only: the owner asked to see it in Settings.
   * @param {unknown} name @returns {Promise<string | undefined>}
   */
  function valueOf(name) {
    const wanted = keyName(name);
    if (wanted === undefined) return Promise.resolve(undefined);
    return exclusive(async () => (await read()).find((key) => key.name === wanted)?.value);
  }

  return Object.freeze({ save, list, remove, resolve, values, valueOf });
}

module.exports = { VAULT_KEYS_DOCUMENT_KEY, createVaultKeys };
