const crypto = require("node:crypto");
const { readContact } = require("./vendor/std.cjs");

/**
 * The vault document that holds contact details. They are not secret (the agent reads them in
 * full through `list_vault`), but they live in the same encrypted vault as the keys and the
 * engine's broker may not read or write the document itself.
 */
const VAULT_CONTACTS_DOCUMENT_KEY = "vault-contacts";
const TARGET = Object.freeze({
  documentKey: VAULT_CONTACTS_DOCUMENT_KEY,
  binding: "vault-contacts.v1"
});
const FORMAT_VERSION = 1;
const CONTACT_ID = /^[0-9a-f]{24}$/;
const MAX_CONTACTS = 64;

class VaultContactError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "VaultContactError";
  }
}

/**
 * @typedef {import("./vendor/std.cjs").ContactDetails} ContactDetails
 * @typedef {ContactDetails & { id: string, savedAt: string }} VaultContact
 * @typedef {import("./vault-keys.cjs").VaultKeyStorage} VaultContactStorage
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** @param {unknown} document @returns {VaultContact[]} */
function parseDocument(document) {
  if (document === null) return [];
  if (
    !isRecord(document) ||
    document.version !== FORMAT_VERSION ||
    !Array.isArray(document.contacts) ||
    document.contacts.length > MAX_CONTACTS
  )
    throw new VaultContactError("Saved contact details could not be read");
  return document.contacts.map((entry) => {
    if (!isRecord(entry)) throw new VaultContactError("Saved contact details could not be read");
    const { id, savedAt, ...fields } = entry;
    const read = readContact(fields);
    if (
      read.kind !== "ok" ||
      // Stored as saved: every field already in its read form, none blank or unknown.
      Object.keys(fields).length !== Object.keys(read.contact).length ||
      Object.entries(read.contact).some(([field, value]) => fields[field] !== value) ||
      typeof id !== "string" ||
      !CONTACT_ID.test(id) ||
      typeof savedAt !== "string" ||
      Number.isNaN(Date.parse(savedAt))
    )
      throw new VaultContactError("Saved contact details could not be read");
    return { id, ...read.contact, savedAt };
  });
}

/**
 * Contact details the agent may type into forms: name, email, phone and an address. Only the
 * main process writes them; `list` returns every field.
 * @param {{ vault: VaultContactStorage, now?: () => Date, newId?: () => string }} options
 */
function createVaultContacts({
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
  /** @param {VaultContact[]} contacts */
  const write = (contacts) => vault.writeDocument(TARGET, { version: FORMAT_VERSION, contacts });

  /**
   * Adds an item (no `id`), or replaces the fields of the saved one with that `id`. Every field
   * is given each time: one left out or blank is removed.
   * @param {{ id?: unknown, contact: unknown }} input
   * @returns {Promise<"saved">}
   */
  async function save(input) {
    const checked = readContact(isRecord(input?.contact) ? input.contact : {});
    if (checked.kind !== "ok")
      throw new VaultContactError(`Contact details refused: ${checked.field} (${checked.issue})`);
    const id = input?.id;
    if (id !== undefined && (typeof id !== "string" || !CONTACT_ID.test(id)))
      throw new VaultContactError("There are no saved details to change");
    return exclusive(async () => {
      const contacts = await read();
      const current = id === undefined ? undefined : contacts.find((saved) => saved.id === id);
      if (id !== undefined && current === undefined)
        throw new VaultContactError("There are no saved details to change");
      if (current === undefined && contacts.length >= MAX_CONTACTS)
        throw new VaultContactError(`Arden keeps at most ${MAX_CONTACTS} contact details`);
      const next = { id: current?.id ?? newId(), ...checked.contact, savedAt: now().toISOString() };
      await write(
        current === undefined
          ? [...contacts, next]
          : contacts.map((saved) => (saved === current ? next : saved))
      );
      return /** @type {const} */ ("saved");
    });
  }

  /** @returns {Promise<VaultContact[]>} */
  function list() {
    return exclusive(async () => (await read()).map((contact) => ({ ...contact })));
  }

  /** @param {unknown} id @returns {Promise<boolean>} */
  function remove(id) {
    if (typeof id !== "string" || !CONTACT_ID.test(id)) return Promise.resolve(false);
    return exclusive(async () => {
      const contacts = await read();
      const kept = contacts.filter((saved) => saved.id !== id);
      if (kept.length === contacts.length) return false;
      await write(kept);
      return true;
    });
  }

  return Object.freeze({ save, list, remove });
}

module.exports = { VAULT_CONTACTS_DOCUMENT_KEY, createVaultContacts };
