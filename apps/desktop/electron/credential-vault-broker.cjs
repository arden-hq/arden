const { cloneJson, isPlainObject, validateJson } = require("./credential-vault-values.cjs");
const { SITE_SECRETS_DOCUMENT_KEY } = require("./site-secrets.cjs");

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
 *   | { operation: "write_document", requestId: string, target: VaultTarget, value: unknown }} CredentialVaultRequest
 */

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
    default:
      throw new TypeError("Invalid credential vault request");
  }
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
    default:
      throw new TypeError("Invalid credential vault request");
  }
}

/** @param {unknown} value @param {string} key @returns {VaultTarget} */
function parseTarget(value, key) {
  requireExactKeys(value, [key, "binding"]);
  const reference = value[key];
  if (
    typeof reference !== "string" ||
    (key === "documentKey" && reference === SITE_SECRETS_DOCUMENT_KEY) ||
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
