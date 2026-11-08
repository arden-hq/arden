const fs = require("node:fs/promises");
const path = require("node:path");
const { writeAtomic } = require("./vendor/std.cjs");
const { errorCode } = require("./unknown.cjs");
const { cloneJson, isPlainObject, validateJson } = require("./credential-vault-values.cjs");

const FORMAT_VERSION = 1;
const MAX_ENCRYPTED_BYTES = 640 * 1_024;
const MAX_PLAINTEXT_BYTES = 512 * 1_024;
const MAX_ENTRIES = 128;
const MAX_REFERENCE_LENGTH = 256;
const MAX_BINDING_LENGTH = 16_384;
const MAX_CLIENT_ID_LENGTH = 8_192;
const MAX_SECRET_LENGTH = 16_384;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const SECRET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;

/** @typedef {{ credentialKey: string, binding: string }} OAuthTarget */
/** @typedef {{ secretKey: string, binding: string }} TransportTarget */
/** @typedef {{ documentKey: string, binding: string }} DocumentTarget */
/** @typedef {{ clientIdReference: string, clientSecretReference: string }} ClientReference */
/**
 * @typedef {{
 *   version: number,
 *   oauth: readonly { target: OAuthTarget, credentials: unknown }[],
 *   clients: readonly { reference: ClientReference, client: { clientId: string, clientSecret: string } }[],
 *   transport: readonly { target: TransportTarget, secrets: Record<string, string> }[],
 *   documents: readonly { target: DocumentTarget, value: unknown }[],
 * }} VaultState
 */
/** @typedef {"unavailable" | "corrupt" | "operation" | "invalid" | "identity"} CredentialVaultErrorCode */
/**
 * @typedef {{
 *   encryptString(plainText: string): Buffer,
 *   decryptString(encrypted: Buffer): string,
 *   isEncryptionAvailable?: () => boolean,
 *   getSelectedStorageBackend?: () => string,
 * }} VaultSafeStorage
 */

/** @type {Readonly<VaultState>} */
const EMPTY_STATE = Object.freeze({
  version: FORMAT_VERSION,
  oauth: Object.freeze([]),
  clients: Object.freeze([]),
  transport: Object.freeze([]),
  documents: Object.freeze([])
});

class CredentialVaultError extends Error {
  /** @param {CredentialVaultErrorCode} code */
  constructor(code) {
    const messages = {
      unavailable: "Secure credential storage is unavailable",
      corrupt: "Secure credential storage could not be opened",
      operation: "Secure credential storage operation failed",
      invalid: "The credential request is invalid",
      identity: "The credential identity does not match"
    };
    super(messages[code] ?? messages.operation);
    this.name = "CredentialVaultError";
    this.code = code;
  }
}

const invalid = () => new CredentialVaultError("invalid");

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
      if (
        process.platform === "linux" &&
        typeof storage.getSelectedStorageBackend === "function" &&
        storage.getSelectedStorageBackend() === "basic_text"
      )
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
      if (errorCode(error) === "ENOENT") return EMPTY_STATE;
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
      return parseState(JSON.parse(plaintext));
    } catch (error) {
      if (error instanceof CredentialVaultError && error.code === "corrupt") throw error;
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
      if (process.platform !== "win32") await fs.chmod(directory, 0o700);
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

/** @param {unknown} value @returns {VaultState} */
function parseState(value) {
  requireExactObject(value, ["version", "oauth", "clients", "transport", "documents"]);
  if (value.version !== FORMAT_VERSION) throw new CredentialVaultError("corrupt");
  if (
    !Array.isArray(value.oauth) ||
    !Array.isArray(value.clients) ||
    !Array.isArray(value.transport) ||
    !Array.isArray(value.documents) ||
    value.oauth.length > MAX_ENTRIES ||
    value.clients.length > MAX_ENTRIES ||
    value.transport.length > MAX_ENTRIES ||
    value.documents.length > MAX_ENTRIES
  )
    throw new CredentialVaultError("corrupt");

  const oauth = value.oauth.map((entry) => {
    requireExactObject(entry, ["target", "credentials"]);
    return {
      target: parseOAuthTarget(entry.target),
      credentials: parseOAuthCredentials(entry.credentials)
    };
  });
  const clients = value.clients.map((entry) => {
    requireExactObject(entry, ["reference", "client"]);
    return {
      reference: parseClientReference(entry.reference),
      client: parseClient(entry.client)
    };
  });
  const transport = value.transport.map((entry) => {
    requireExactObject(entry, ["target", "secrets"]);
    return {
      target: parseTransportTarget(entry.target),
      secrets: parseTransportSecrets(entry.secrets)
    };
  });
  const documents = value.documents.map((entry) => {
    requireExactObject(entry, ["target", "value"]);
    return {
      target: parseDocumentTarget(entry.target),
      value: parseDocument(entry.value)
    };
  });
  assertUnique(oauth.map((entry) => entry.target.credentialKey));
  assertUnique(
    clients.map(
      (entry) => `${entry.reference.clientIdReference}\n${entry.reference.clientSecretReference}`
    )
  );
  assertUnique(transport.map((entry) => entry.target.secretKey));
  assertUnique(documents.map((entry) => entry.target.documentKey));
  return { version: FORMAT_VERSION, oauth, clients, transport, documents };
}

/** @param {unknown} value @returns {OAuthTarget} */
function parseOAuthTarget(value) {
  requireExactObject(value, ["credentialKey", "binding"]);
  return {
    credentialKey: requireReference(value.credentialKey),
    binding: requireBinding(value.binding)
  };
}

/** @param {unknown} value @returns {TransportTarget} */
function parseTransportTarget(value) {
  requireExactObject(value, ["secretKey", "binding"]);
  return {
    secretKey: requireReference(value.secretKey),
    binding: requireBinding(value.binding)
  };
}

/** @param {unknown} value @returns {DocumentTarget} */
function parseDocumentTarget(value) {
  requireExactObject(value, ["documentKey", "binding"]);
  return {
    documentKey: requireReference(value.documentKey),
    binding: requireBinding(value.binding)
  };
}

/** @param {unknown} value @returns {unknown} */
function parseDocument(value) {
  validateJson(value, { nodes: 0 }, 0, invalid);
  return cloneJson(value, invalid);
}

/** @param {unknown} value @returns {ClientReference} */
function parseClientReference(value) {
  requireExactObject(value, ["clientIdReference", "clientSecretReference"]);
  return {
    clientIdReference: requireReference(value.clientIdReference),
    clientSecretReference: requireReference(value.clientSecretReference)
  };
}

/** @param {unknown} value @returns {{ clientId: string, clientSecret: string }} */
function parseClient(value) {
  requireExactObject(value, ["clientId", "clientSecret"]);
  if (
    typeof value.clientId !== "string" ||
    value.clientId.length < 1 ||
    value.clientId.length > MAX_CLIENT_ID_LENGTH ||
    typeof value.clientSecret !== "string" ||
    value.clientSecret.length < 1 ||
    value.clientSecret.length > MAX_SECRET_LENGTH
  )
    throw new CredentialVaultError("invalid");
  return { clientId: value.clientId, clientSecret: value.clientSecret };
}

/** @param {unknown} value @returns {unknown} */
function parseOAuthCredentials(value) {
  if (!isPlainObject(value)) throw invalid();
  if (
    Object.keys(value).some((key) => !["tokens", "client_information", "discovery"].includes(key))
  ) {
    throw new CredentialVaultError("invalid");
  }
  for (const part of Object.values(value)) requireJsonRecord(part);
  return cloneJson(value, invalid);
}

/** @param {unknown} value @returns {Record<string, string>} */
function parseTransportSecrets(value) {
  if (!isPlainObject(value)) throw invalid();
  const entries = Object.entries(value);
  if (entries.length > 128) throw new CredentialVaultError("invalid");
  /** @type {[string, string][]} */
  const secrets = [];
  for (const [name, secret] of entries) {
    if (
      !SECRET_NAME_PATTERN.test(name) ||
      typeof secret !== "string" ||
      secret.length < 1 ||
      secret.length > MAX_SECRET_LENGTH
    )
      throw new CredentialVaultError("invalid");
    secrets.push([name, secret]);
  }
  return Object.fromEntries(secrets);
}

/** @param {unknown} value */
function requireJsonRecord(value) {
  if (!isPlainObject(value)) throw invalid();
  validateJson(value, { nodes: 0 }, 0, invalid);
}

/**
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {asserts value is Record<string, unknown>}
 */
function requireExactObject(value, keys) {
  if (!isPlainObject(value)) throw invalid();
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new CredentialVaultError("invalid");
  }
}

/** @param {unknown} value @returns {string} */
function requireReference(value) {
  if (
    typeof value !== "string" ||
    value.length > MAX_REFERENCE_LENGTH ||
    !REFERENCE_PATTERN.test(value)
  )
    throw new CredentialVaultError("invalid");
  return value;
}

/** @param {unknown} value @returns {string} */
function requireBinding(value) {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > MAX_BINDING_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw new CredentialVaultError("invalid");
  return value;
}

/** @param {ClientReference} left @param {ClientReference} right */
function sameReference(left, right) {
  return (
    left.clientIdReference === right.clientIdReference &&
    left.clientSecretReference === right.clientSecretReference
  );
}

/** @param {string} stored @param {string} requested */
function assertSameBinding(stored, requested) {
  if (stored !== requested) throw new CredentialVaultError("identity");
}

/** @param {readonly string[]} values */
function assertUnique(values) {
  if (new Set(values).size !== values.length) throw new CredentialVaultError("corrupt");
}

module.exports = {
  createCredentialVault
};
