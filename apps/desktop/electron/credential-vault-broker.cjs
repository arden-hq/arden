const { cloneJson, isPlainObject, validateJson } = require("./credential-vault-values.cjs");
const { SITE_SECRETS_DOCUMENT_KEY } = require("./site-secrets.cjs");
const { VAULT_KEYS_DOCUMENT_KEY } = require("./vault-keys.cjs");
const { VAULT_CONTACTS_DOCUMENT_KEY } = require("./vault-contacts.cjs");
const { VAULT_CARDS_DOCUMENT_KEY } = require("./vault-cards.cjs");

/**
 * Documents only the main process reads or writes. Keys, passwords, card numbers and security codes
 * never cross to the engine; contact details and cards' safe fields reach it through `list_vault`
 * only, and only the owner changes them.
 */
const HOST_ONLY_DOCUMENTS = new Set([
  SITE_SECRETS_DOCUMENT_KEY,
  VAULT_KEYS_DOCUMENT_KEY,
  VAULT_CONTACTS_DOCUMENT_KEY,
  VAULT_CARDS_DOCUMENT_KEY
]);

const MAX_MESSAGE_BYTES = 640 * 1_024;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const invalidRequest = () => new TypeError("Invalid credential vault request");
const invalidValue = () => new TypeError("Invalid credential vault value");
const SECRET_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/;

/**
 * @typedef {Pick<ReturnType<typeof import("./credential-vault.cjs").createCredentialVault>,
 *   "read" | "write" | "clear" | "resolveClient" | "readTransportSecrets" | "writeTransportSecrets"
 *   | "clearTransportSecrets" | "readDocument" | "writeDocument" | "clearDocument">} CredentialVault
 */
/** @typedef {Record<string, string>} VaultTarget */
/**
 * @typedef {{ operation: "read" | "clear" | "read_transport_secrets" | "clear_transport_secrets" | "read_document" | "clear_document", requestId: string, target: VaultTarget }
 *   | { operation: "write", requestId: string, target: VaultTarget, credentials: unknown }
 *   | { operation: "resolve_client", requestId: string, reference: { clientIdReference: string, clientSecretReference: string } }
 *   | { operation: "write_transport_secrets", requestId: string, target: VaultTarget, secrets: Record<string, string> }
 *   | { operation: "write_document", requestId: string, target: VaultTarget, value: unknown }
 *   | { operation: "list_vault", requestId: string }
 *   | { operation: "key_environment", requestId: string, runId: string, ids: string[], reach: "all" | "remote" }
 *   | { operation: "find_secrets", requestId: string, text: string }
 *   | { operation: "end_key_session", requestId: string, runId: string }} CredentialVaultRequest
 */
/**
 * The Vault's operations, on the vault the main process hands the broker (`vault-host.cjs`).
 * @typedef {{
 *   listVault(): Promise<unknown>,
 *   keyEnvironment(request: { runId: string, ids: string[], reach: "all" | "remote" }): Promise<unknown>,
 *   findSecrets(text: string): Promise<unknown>,
 *   endKeySession(runId: string): Promise<unknown>,
 * }} VaultHostOperations
 */
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_KEY_IDS = 16;
/** A saved key's id (`vault-keys.cjs`): the engine asks for the keys a run was allowed by id. */
const KEY_ID_PATTERN = /^[0-9a-f]{24}$/;
const MAX_FIND_CHARS = 256 * 1_024;

/**
 * @param {unknown} input
 * @returns {{ kind: "request", request: CredentialVaultRequest } | { kind: "invalid", requestId: string } | null}
 */
function parseCredentialVaultRequest(input) {
  if (!isPlainObject(input) || input.type !== "credential_vault_request") return null;
  if (typeof input.requestId !== "string" || !REQUEST_ID_PATTERN.test(input.requestId)) return null;
  if (serializedSize(input) > MAX_MESSAGE_BYTES) {
    return { kind: "invalid", requestId: input.requestId };
  }
  try {
    return {
      kind: "request",
      request: parseRequest(input, input.requestId)
    };
  } catch {
    return { kind: "invalid", requestId: input.requestId };
  }
}

/** @param {unknown} vault @param {CredentialVaultRequest} request @returns {Promise<unknown>} */
async function executeCredentialVaultRequest(vault, request) {
  requireVault(vault);
  switch (request.operation) {
    case "read":
      return normalizeResult(await vault.read(request.target));
    case "write":
      await vault.write(request.target, request.credentials);
      return null;
    case "clear":
      await vault.clear(request.target);
      return null;
    case "resolve_client":
      return normalizeResult(await vault.resolveClient(request.reference));
    case "read_transport_secrets":
      return normalizeResult(await vault.readTransportSecrets(request.target));
    case "write_transport_secrets":
      await vault.writeTransportSecrets(request.target, request.secrets);
      return null;
    case "clear_transport_secrets":
      await vault.clearTransportSecrets(request.target);
      return null;
    case "read_document":
      return normalizeResult(await vault.readDocument(request.target));
    case "write_document":
      await vault.writeDocument(request.target, request.value);
      return null;
    case "clear_document":
      await vault.clearDocument(request.target);
      return null;
    case "list_vault":
      return normalizeResult(await vaultHost(vault).listVault());
    case "key_environment":
      return normalizeResult(
        await vaultHost(vault).keyEnvironment({
          runId: request.runId,
          ids: request.ids,
          reach: request.reach
        })
      );
    case "find_secrets":
      return normalizeResult(await vaultHost(vault).findSecrets(request.text));
    case "end_key_session":
      return normalizeResult(await vaultHost(vault).endKeySession(request.runId));
    default:
      throw new TypeError("Invalid credential vault request");
  }
}

/**
 * The Vault's operations, or a refusal: a vault without them (no Vault host) answers nothing.
 * @param {unknown} vault
 * @returns {VaultHostOperations}
 */
function vaultHost(vault) {
  if (
    !isPlainObject(vault) ||
    typeof vault.listVault !== "function" ||
    typeof vault.keyEnvironment !== "function" ||
    typeof vault.findSecrets !== "function" ||
    typeof vault.endKeySession !== "function"
  )
    throw new TypeError("The Vault is unavailable");
  return /** @type {VaultHostOperations} */ (/** @type {unknown} */ (vault));
}

/** @param {unknown} value @returns {CredentialVault} */
function requireCredentialVault(value) {
  requireVault(value);
  return value;
}

/**
 * @param {Record<string, unknown>} input
 * @param {string} requestId
 * @returns {CredentialVaultRequest}
 */
function parseRequest(input, requestId) {
  const operation = input.operation;
  switch (operation) {
    case "read":
    case "clear":
      requireExactKeys(input, ["type", "requestId", "operation", "target"]);
      return {
        operation,
        requestId,
        target: parseTarget(input.target, "credentialKey")
      };
    case "write":
      requireExactKeys(input, ["type", "requestId", "operation", "target", "credentials"]);
      return {
        operation,
        requestId,
        target: parseTarget(input.target, "credentialKey"),
        credentials: parseCredentials(input.credentials)
      };
    case "resolve_client":
      requireExactKeys(input, ["type", "requestId", "operation", "reference"]);
      return {
        operation,
        requestId,
        reference: parseClientReference(input.reference)
      };
    case "read_transport_secrets":
    case "clear_transport_secrets":
      requireExactKeys(input, ["type", "requestId", "operation", "target"]);
      return {
        operation,
        requestId,
        target: parseTarget(input.target, "secretKey")
      };
    case "write_transport_secrets":
      requireExactKeys(input, ["type", "requestId", "operation", "target", "secrets"]);
      return {
        operation,
        requestId,
        target: parseTarget(input.target, "secretKey"),
        secrets: parseTransportSecrets(input.secrets)
      };
    case "read_document":
    case "clear_document":
      requireExactKeys(input, ["type", "requestId", "operation", "target"]);
      return {
        operation,
        requestId,
        target: parseTarget(input.target, "documentKey")
      };
    case "write_document":
      requireExactKeys(input, ["type", "requestId", "operation", "target", "value"]);
      return {
        operation,
        requestId,
        target: parseTarget(input.target, "documentKey"),
        value: parseDocument(input.value)
      };
    case "list_vault":
      requireExactKeys(input, ["type", "requestId", "operation"]);
      return { operation, requestId };
    case "key_environment":
      requireExactKeys(input, ["type", "requestId", "operation", "runId", "ids", "reach"]);
      return {
        operation,
        requestId,
        runId: parseRunId(input.runId),
        ids: parseKeyIds(input.ids),
        reach: parseReach(input.reach)
      };
    case "end_key_session":
      requireExactKeys(input, ["type", "requestId", "operation", "runId"]);
      return { operation, requestId, runId: parseRunId(input.runId) };
    case "find_secrets":
      requireExactKeys(input, ["type", "requestId", "operation", "text"]);
      if (typeof input.text !== "string" || input.text.length > MAX_FIND_CHARS)
        throw invalidRequest();
      return { operation, requestId, text: input.text };
    default:
      throw new TypeError("Invalid credential vault request");
  }
}

/** @param {unknown} value @returns {string} */
function parseRunId(value) {
  if (typeof value !== "string" || !RUN_ID_PATTERN.test(value)) throw invalidRequest();
  return value;
}

/** @param {unknown} value @returns {string[]} */
function parseKeyIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KEY_IDS)
    throw invalidRequest();
  for (const id of value)
    if (typeof id !== "string" || !KEY_ID_PATTERN.test(id)) throw invalidRequest();
  return [...new Set(value)];
}

/** @param {unknown} value @returns {"all" | "remote"} */
function parseReach(value) {
  if (value !== "all" && value !== "remote") throw invalidRequest();
  return value;
}

/** @param {unknown} value @param {string} key @returns {VaultTarget} */
function parseTarget(value, key) {
  requireExactKeys(value, [key, "binding"]);
  const reference = value[key];
  if (
    typeof reference !== "string" ||
    (key === "documentKey" && HOST_ONLY_DOCUMENTS.has(reference)) ||
    !REFERENCE_PATTERN.test(reference) ||
    typeof value.binding !== "string" ||
    value.binding.length < 1 ||
    value.binding.length > 16_384 ||
    /[\u0000-\u001f\u007f]/.test(value.binding)
  )
    throw new TypeError("Invalid credential vault request");
  return { [key]: reference, binding: value.binding };
}

/** @param {unknown} value */
function parseClientReference(value) {
  requireExactKeys(value, ["clientIdReference", "clientSecretReference"]);
  if (
    typeof value.clientIdReference !== "string" ||
    !REFERENCE_PATTERN.test(value.clientIdReference) ||
    typeof value.clientSecretReference !== "string" ||
    !REFERENCE_PATTERN.test(value.clientSecretReference)
  )
    throw new TypeError("Invalid credential vault request");
  return {
    clientIdReference: value.clientIdReference,
    clientSecretReference: value.clientSecretReference
  };
}

/** @param {unknown} value */
function parseCredentials(value) {
  if (!isPlainObject(value)) throw invalidRequest();
  if (
    Object.keys(value).some((key) => !["tokens", "client_information", "discovery"].includes(key))
  ) {
    throw new TypeError("Invalid credential vault request");
  }
  const budget = { nodes: 0 };
  for (const part of Object.values(value)) {
    if (!isPlainObject(part)) throw invalidRequest();
    validateJson(part, budget, 0, invalidValue);
  }
  return cloneJson(value, invalidValue);
}

/** @param {unknown} value @returns {Record<string, string>} */
function parseTransportSecrets(value) {
  if (!isPlainObject(value)) throw invalidRequest();
  const entries = Object.entries(value);
  if (entries.length > 128) throw new TypeError("Invalid credential vault request");
  /** @type {[string, string][]} */
  const secrets = [];
  for (const [name, secret] of entries) {
    if (
      !SECRET_NAME_PATTERN.test(name) ||
      typeof secret !== "string" ||
      secret.length < 1 ||
      secret.length > 16_384
    )
      throw new TypeError("Invalid credential vault request");
    secrets.push([name, secret]);
  }
  return Object.fromEntries(secrets);
}

/** @param {unknown} value */
function parseDocument(value) {
  validateJson(value, { nodes: 0 }, 0, invalidValue);
  return cloneJson(value, invalidValue);
}

/** @param {unknown} value */
function normalizeResult(value) {
  if (value === null) return null;
  const budget = { nodes: 0 };
  validateJson(value, budget, 0, invalidValue);
  const result = cloneJson(value, invalidValue);
  if (serializedSize(result) > MAX_MESSAGE_BYTES) {
    throw new TypeError("Invalid credential vault result");
  }
  return result;
}

/**
 * @param {unknown} value
 * @returns {asserts value is CredentialVault}
 */
function requireVault(value) {
  const methods = [
    "read",
    "write",
    "clear",
    "resolveClient",
    "readTransportSecrets",
    "writeTransportSecrets",
    "clearTransportSecrets",
    "readDocument",
    "writeDocument",
    "clearDocument"
  ];
  if (!isPlainObject(value) || methods.some((method) => typeof value[method] !== "function")) {
    throw new TypeError("A secure credential vault is required");
  }
}

/**
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {asserts value is Record<string, unknown>}
 */
function requireExactKeys(value, keys) {
  if (!isPlainObject(value)) throw invalidRequest();
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new TypeError("Invalid credential vault request");
  }
}

/** @param {unknown} value */
function serializedSize(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

module.exports = {
  executeCredentialVaultRequest,
  parseCredentialVaultRequest,
  requireCredentialVault
};
