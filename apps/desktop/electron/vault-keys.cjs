const { keyName, storedAddresses, variableOf } = require("./vendor/shared.cjs");

/** The vault document that holds the keys. The engine's broker may never read or write it. */
const VAULT_KEYS_DOCUMENT_KEY = "vault-keys";
const TARGET = Object.freeze({ documentKey: VAULT_KEYS_DOCUMENT_KEY, binding: "vault-keys.v1" });
const FORMAT_VERSION = 1;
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
 * @typedef {{ name: string, value: string, addresses: string[], savedAt: string }} VaultKey
 * @typedef {{ name: string, variable: string, addresses: string[], savedAt: string }} VaultKeyEntry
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
      savedAt === undefined
    )
      throw new VaultKeyError("Saved keys could not be read");
    return { name, value, addresses, savedAt };
  });
  const variables = keys.map((key) => variableOf(key.name));
  if (new Set(variables).size !== variables.length)
    throw new VaultKeyError("Saved keys could not be read");
  return keys;
}

/**
 * API keys the agent's commands may use without reading them. They live in the main process's
 * encrypted vault beside the saved passwords; `list` returns names and addresses only, and only
 * the key proxy (`values`, `resolve`) and the output scrub (`values`) read a value.
 * @param {{ vault: VaultKeyStorage, now?: () => Date }} options
 */
function createVaultKeys({ vault, now = () => new Date() }) {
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
   * @param {{ name: unknown, value?: unknown, addresses: unknown, onlyNew?: unknown }} input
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
          ? { name, value: current.value, addresses, savedAt: current.savedAt }
          : { name, value: /** @type {string} */ (value), addresses, savedAt: now().toISOString() };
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
   * The saved keys with these names, values included. Main process only: the key proxy.
   * @param {readonly string[]} names
   * @returns {Promise<VaultKey[]>}
   */
  function resolve(names) {
    return exclusive(async () => (await read()).filter((key) => names.includes(key.name)));
  }

  /** Every saved value, for the output scrub. @returns {Promise<string[]>} */
  function values() {
    return exclusive(async () => (await read()).map((key) => key.value));
  }

  return Object.freeze({ save, list, remove, resolve, values });
}

module.exports = { VAULT_KEYS_DOCUMENT_KEY, createVaultKeys };
