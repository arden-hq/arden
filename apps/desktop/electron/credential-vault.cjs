const fs = require("node:fs/promises");
const path = require("node:path");
const { writeAtomic } = require("./vendor/std.cjs");
const { parseJsonText } = require("./unknown.cjs");
const { isMissingFile } = require("./errno-values.cjs");
const { cloneJson, isPlainObject, validateJson } = require("./credential-vault-values.cjs");
const {
  CREDENTIAL_VAULT_ERROR_CODE,
  CredentialVaultError,
  EMPTY_STATE,
  FORMAT_VERSION,
  assertSameBinding,
  invalid,
  parseClient,
  parseClientReference,
  parseDocument,
  parseDocumentTarget,
  parseOAuthCredentials,
  parseOAuthTarget,
  parseState,
  parseTransportSecrets,
  parseTransportTarget,
  sameReference
} = require("./credential-vault-state.cjs");

/** @typedef {import("./credential-vault-state.cjs").VaultState} VaultState */
/** @typedef {import("./credential-vault-state.cjs").VaultSafeStorage} VaultSafeStorage */
/** @typedef {import("./credential-vault-state.cjs").OAuthTarget} OAuthTarget */
/** @typedef {import("./credential-vault-state.cjs").TransportTarget} TransportTarget */
/** @typedef {import("./credential-vault-state.cjs").DocumentTarget} DocumentTarget */
/** @typedef {import("./credential-vault-state.cjs").ClientReference} ClientReference */

const MAX_ENCRYPTED_BYTES = 640 * 1_024;
const MAX_PLAINTEXT_BYTES = 512 * 1_024;
/** @param {{ safeStorage?: VaultSafeStorage, userDataPath?: unknown }} [options] */
function createCredentialVault(options) {
  const { safeStorage, userDataPath } = options ?? {};

  if (
    !safeStorage ||
    typeof safeStorage.encryptString !== "function" ||
    typeof safeStorage.decryptString !== "function"
  )
    throw new TypeError("Electron safeStorage is required");
  if (typeof userDataPath !== "string" || !path.isAbsolute(userDataPath)) {
    throw new TypeError("The Electron userData path must be absolute");
  }
  const storage = safeStorage;

  const encryptedPath = path.join(userDataPath, "auth", "credentials.bin");
  /** @type {Promise<unknown>} */
  let storageTail = Promise.resolve();

  /**
   * @template T
   * @param {() => Promise<T>} operation
   * @returns {Promise<T>}
   */
  function runExclusive(operation) {
    const run = storageTail.then(operation, operation);
    storageTail = run.catch(() => {});
    return run;
  }

  function encryptionAvailable() {
    try {
      if (typeof storage.isEncryptionAvailable !== "function" || !storage.isEncryptionAvailable())
        return false;
      return true;
    } catch {
      return false;
    }
  }

  /** @returns {Promise<Readonly<VaultState>>} */
  async function readEncrypted() {
    if (!encryptionAvailable()) throw new CredentialVaultError("unavailable");
    let handle;
    try {
      handle = await fs.open(encryptedPath, "r");
    } catch (error) {
      if (isMissingFile(error)) return EMPTY_STATE;
      throw new CredentialVaultError("operation");
    }
    try {
      const file = await handle.stat();
      if (!file.isFile() || file.size < 1 || file.size > MAX_ENCRYPTED_BYTES) {
        throw new CredentialVaultError("corrupt");
      }
      const encrypted = await handle.readFile();
      const plaintext = storage.decryptString(encrypted);
      if (
        typeof plaintext !== "string" ||
        Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES
      )
        throw new CredentialVaultError("corrupt");
      return parseState(parseJsonText(plaintext));
    } catch (error) {
      if (
        error instanceof CredentialVaultError &&
        error.code === CREDENTIAL_VAULT_ERROR_CODE.corrupt
      )
        throw error;
      throw new CredentialVaultError("corrupt");
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** @param {VaultState} state */
  async function writeEncrypted(state) {
    if (!encryptionAvailable()) throw new CredentialVaultError("unavailable");
    const plaintext = JSON.stringify(parseState(state));
    if (Buffer.byteLength(plaintext, "utf8") > MAX_PLAINTEXT_BYTES) {
      throw new CredentialVaultError("invalid");
    }
    const directory = path.dirname(encryptedPath);
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.chmod(directory, 0o700);
      const encrypted = storage.encryptString(plaintext);
      if (!Buffer.isBuffer(encrypted) || encrypted.byteLength > MAX_ENCRYPTED_BYTES) {
        throw new CredentialVaultError("unavailable");
      }
      await writeAtomic(encryptedPath, encrypted);
    } catch (error) {
      if (error instanceof CredentialVaultError) throw error;
      throw new CredentialVaultError("operation");
    }
  }

  /** @param {unknown} target */
  async function read(target) {
    const validTarget = parseOAuthTarget(target);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.oauth.find(
        (candidate) => candidate.target.credentialKey === validTarget.credentialKey
      );
      if (!entry) return null;
      assertSameBinding(entry.target.binding, validTarget.binding);
      return entry.credentials;
    });
  }

  /** @param {unknown} target @param {unknown} credentials */
  async function write(target, credentials) {
    const validTarget = parseOAuthTarget(target);
    const validCredentials = parseOAuthCredentials(credentials);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const index = state.oauth.findIndex(
        (candidate) => candidate.target.credentialKey === validTarget.credentialKey
      );
      if (index >= 0) assertSameBinding(state.oauth[index].target.binding, validTarget.binding);
      const oauth =
        index < 0
          ? [...state.oauth, { target: validTarget, credentials: validCredentials }]
          : state.oauth.map((entry, entryIndex) =>
              entryIndex === index ? { target: validTarget, credentials: validCredentials } : entry
            );
      await writeEncrypted({ ...state, oauth });
    });
  }

  /** @param {unknown} target */
  async function clear(target) {
    const validTarget = parseOAuthTarget(target);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.oauth.find(
        (candidate) => candidate.target.credentialKey === validTarget.credentialKey
      );
      if (!entry) return;
      assertSameBinding(entry.target.binding, validTarget.binding);
      await writeEncrypted({
        ...state,
        oauth: state.oauth.filter((candidate) => candidate !== entry)
      });
    });
  }

  /** @param {unknown} reference */
  async function resolveClient(reference) {
    const validReference = parseClientReference(reference);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.clients.find((candidate) =>
        sameReference(candidate.reference, validReference)
      );
      return entry?.client ?? null;
    });
  }

  /** @param {unknown} reference @param {unknown} client */
  async function setClient(reference, client) {
    const validReference = parseClientReference(reference);
    const validClient = parseClient(client);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const index = state.clients.findIndex((candidate) =>
        sameReference(candidate.reference, validReference)
      );
      const clients =
        index < 0
          ? [...state.clients, { reference: validReference, client: validClient }]
          : state.clients.map((entry, entryIndex) =>
              entryIndex === index ? { reference: validReference, client: validClient } : entry
            );
      await writeEncrypted({ ...state, clients });
    });
  }

  /** @param {unknown} reference */
  async function clearClient(reference) {
    const validReference = parseClientReference(reference);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const clients = state.clients.filter(
        (candidate) => !sameReference(candidate.reference, validReference)
      );
      if (clients.length === state.clients.length) return;
      await writeEncrypted({ ...state, clients });
    });
  }

  /** @param {unknown} target */
  async function readTransportSecrets(target) {
    const validTarget = parseTransportTarget(target);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.transport.find(
        (candidate) => candidate.target.secretKey === validTarget.secretKey
      );
      if (!entry) return null;
      assertSameBinding(entry.target.binding, validTarget.binding);
      return entry.secrets;
    });
  }

  /** @param {unknown} target @param {unknown} secrets */
  async function writeTransportSecrets(target, secrets) {
    const validTarget = parseTransportTarget(target);
    const validSecrets = parseTransportSecrets(secrets);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const index = state.transport.findIndex(
        (candidate) => candidate.target.secretKey === validTarget.secretKey
      );
      if (index >= 0) assertSameBinding(state.transport[index].target.binding, validTarget.binding);
      const transport =
        index < 0
          ? [...state.transport, { target: validTarget, secrets: validSecrets }]
          : state.transport.map((entry, entryIndex) =>
              entryIndex === index ? { target: validTarget, secrets: validSecrets } : entry
            );
      await writeEncrypted({ ...state, transport });
    });
  }

  /** @param {unknown} target */
  async function clearTransportSecrets(target) {
    const validTarget = parseTransportTarget(target);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.transport.find(
        (candidate) => candidate.target.secretKey === validTarget.secretKey
      );
      if (!entry) return;
      assertSameBinding(entry.target.binding, validTarget.binding);
      await writeEncrypted({
        ...state,
        transport: state.transport.filter((candidate) => candidate !== entry)
      });
    });
  }

  /** @param {unknown} target */
  async function readDocument(target) {
    const validTarget = parseDocumentTarget(target);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.documents.find(
        (candidate) => candidate.target.documentKey === validTarget.documentKey
      );
      if (!entry) return null;
      assertSameBinding(entry.target.binding, validTarget.binding);
      return entry.value;
    });
  }

  /** @param {unknown} target @param {unknown} value */
  async function writeDocument(target, value) {
    const validTarget = parseDocumentTarget(target);
    const validValue = parseDocument(value);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const index = state.documents.findIndex(
        (candidate) => candidate.target.documentKey === validTarget.documentKey
      );
      if (index >= 0) assertSameBinding(state.documents[index].target.binding, validTarget.binding);
      const documents =
        index < 0
          ? [...state.documents, { target: validTarget, value: validValue }]
          : state.documents.map((entry, entryIndex) =>
              entryIndex === index ? { target: validTarget, value: validValue } : entry
            );
      await writeEncrypted({ ...state, documents });
    });
  }

  /** @param {unknown} target */
  async function clearDocument(target) {
    const validTarget = parseDocumentTarget(target);
    return runExclusive(async () => {
      const state = await readEncrypted();
      const entry = state.documents.find(
        (candidate) => candidate.target.documentKey === validTarget.documentKey
      );
      if (!entry) return;
      assertSameBinding(entry.target.binding, validTarget.binding);
      await writeEncrypted({
        ...state,
        documents: state.documents.filter((candidate) => candidate !== entry)
      });
    });
  }

  return Object.freeze({
    read,
    write,
    clear,
    resolveClient,
    readTransportSecrets,
    writeTransportSecrets,
    clearTransportSecrets,
    readDocument,
    writeDocument,
    clearDocument,
    setClient,
    clearClient
  });
}

module.exports = {
  createCredentialVault
};
