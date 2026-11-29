const crypto = require("node:crypto");
const { fitsCard, keyName, storedAddresses, variableOf } = require("./vendor/std.cjs");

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
 * @typedef {{ id: string, name: string, variable: string, addresses: string[], savedAt: string }} VaultKeyEntry
 * @typedef {{
 *   readDocument(target: { documentKey: string, binding: string }): Promise<unknown>,
 *   writeDocument(target: { documentKey: string, binding: string }, value: unknown): Promise<void>,
 * }} VaultKeyStorage
 */

/** @param {unknown} value */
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

/** @param {{ vault: VaultKeyStorage, now?: () => Date, newId?: () => string }} options */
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
   * @param {readonly string[]} ids
   * @returns {Promise<VaultKey[]>}
   */
  function resolve(ids) {
    return exclusive(async () => (await read()).filter((key) => ids.includes(key.id)));
  }

  /** @returns {Promise<string[]>} */
  function values() {
    return exclusive(async () => (await read()).map((key) => key.value));
  }

  /** @param {unknown} name @returns {Promise<string | undefined>} */
  function valueOf(name) {
    const wanted = keyName(name);
    if (wanted === undefined) return Promise.resolve(undefined);
    return exclusive(async () => (await read()).find((key) => key.name === wanted)?.value);
  }

  return Object.freeze({ save, list, remove, resolve, values, valueOf });
}

module.exports = { VAULT_KEYS_DOCUMENT_KEY, createVaultKeys };
