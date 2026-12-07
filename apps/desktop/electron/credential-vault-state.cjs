const { parseJsonText } = require("./unknown.cjs");
const { cloneJson, isPlainObject, validateJson } = require("./credential-vault-values.cjs");

const FORMAT_VERSION = 1;
const SHARD_FORMAT_VERSION = 2;
const MAX_ENTRIES = 128;
const MAX_REFERENCE_LENGTH = 256;
const MAX_BINDING_LENGTH = 16_384;
const MAX_CLIENT_ID_LENGTH = 8_192;
const MAX_SECRET_LENGTH = 16_384;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const SECRET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;

const SHARD_KIND = Object.freeze({
  oauth: "oauth",
  clients: "clients",
  transport: "transport",
  documents: "documents"
});

/** @typedef {(typeof SHARD_KIND)[keyof typeof SHARD_KIND]} ShardKind */
/** @typedef {{ credentialKey: string, binding: string }} OAuthTarget */
/** @typedef {{ secretKey: string, binding: string }} TransportTarget */
/** @typedef {{ documentKey: string, binding: string }} DocumentTarget */
/** @typedef {{ clientIdReference: string, clientSecretReference: string }} ClientReference */
/** @typedef {{ version: number, kind: "oauth", target: OAuthTarget, credentials: unknown }} OAuthShard */
/** @typedef {{ version: number, kind: "clients", reference: ClientReference, client: { clientId: string, clientSecret: string } }} ClientShard */
/** @typedef {{ version: number, kind: "transport", target: TransportTarget, secrets: Record<string, string> }} TransportShard */
/** @typedef {{ version: number, kind: "documents", target: DocumentTarget, value: unknown }} DocumentShard */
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

const CREDENTIAL_VAULT_ERROR_CODE = Object.freeze({
  unavailable: "unavailable",
  corrupt: "corrupt",
  operation: "operation",
  invalid: "invalid",
  identity: "identity"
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

/** @param {unknown} value @returns {OAuthShard} */
function parseOAuthShard(value) {
  requireExactObject(value, ["version", "kind", "target", "credentials"]);
  if (value.version !== SHARD_FORMAT_VERSION || value.kind !== SHARD_KIND.oauth)
    throw new CredentialVaultError("corrupt");
  return {
    version: SHARD_FORMAT_VERSION,
    kind: SHARD_KIND.oauth,
    target: parseOAuthTarget(value.target),
    credentials: parseOAuthCredentials(value.credentials)
  };
}

/** @param {unknown} value @returns {ClientShard} */
function parseClientShard(value) {
  requireExactObject(value, ["version", "kind", "reference", "client"]);
  if (value.version !== SHARD_FORMAT_VERSION || value.kind !== SHARD_KIND.clients)
    throw new CredentialVaultError("corrupt");
  return {
    version: SHARD_FORMAT_VERSION,
    kind: SHARD_KIND.clients,
    reference: parseClientReference(value.reference),
    client: parseClient(value.client)
  };
}

/** @param {unknown} value @returns {TransportShard} */
function parseTransportShard(value) {
  requireExactObject(value, ["version", "kind", "target", "secrets"]);
  if (value.version !== SHARD_FORMAT_VERSION || value.kind !== SHARD_KIND.transport)
    throw new CredentialVaultError("corrupt");
  return {
    version: SHARD_FORMAT_VERSION,
    kind: SHARD_KIND.transport,
    target: parseTransportTarget(value.target),
    secrets: parseTransportSecrets(value.secrets)
  };
}

/** @param {unknown} value @returns {DocumentShard} */
function parseDocumentShard(value) {
  requireExactObject(value, ["version", "kind", "target", "value"]);
  if (value.version !== SHARD_FORMAT_VERSION || value.kind !== SHARD_KIND.documents)
    throw new CredentialVaultError("corrupt");
  return {
    version: SHARD_FORMAT_VERSION,
    kind: SHARD_KIND.documents,
    target: parseDocumentTarget(value.target),
    value: parseDocument(value.value)
  };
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
  CREDENTIAL_VAULT_ERROR_CODE,
  CredentialVaultError,
  MAX_ENTRIES,
  SHARD_FORMAT_VERSION,
  SHARD_KIND,
  assertSameBinding,
  parseClient,
  parseClientReference,
  parseClientShard,
  parseDocument,
  parseDocumentShard,
  parseDocumentTarget,
  parseOAuthCredentials,
  parseOAuthShard,
  parseOAuthTarget,
  parseState,
  parseTransportSecrets,
  parseTransportShard,
  parseTransportTarget,
  sameReference
};
