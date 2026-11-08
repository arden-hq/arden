const { isSecureServerUrl } = require("./vendor/std.cjs");

const SITE_SECRETS_DOCUMENT_KEY = "site-secrets";
const TARGET = Object.freeze({
  documentKey: SITE_SECRETS_DOCUMENT_KEY,
  binding: "site-secrets.v1"
});
const FORMAT_VERSION = 1;
const MAX_SECRETS = 64;
const MAX_VALUE_LENGTH = 4_096;
const SECRET_NAME = /^[a-z][a-z0-9_]{0,47}$/;

class SiteSecretError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "SiteSecretError";
  }
}

/**
 * @param {unknown} input
 * @returns {string | undefined}
 */
function siteOrigin(input) {
  if (typeof input !== "string" || input.length > 2_048 || !URL.canParse(input)) return undefined;
  const url = new URL(input);
  return url.origin === input && isSecureServerUrl(input) ? input : undefined;
}

/**
 * @param {string} bound
 * @param {unknown} current
 */
function originMatches(bound, current) {
  if (siteOrigin(bound) === undefined || typeof current !== "string") return false;
  if (!URL.canParse(current)) return false;
  return new URL(current).origin === bound;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @typedef {{ origin: string, name: string, value: string, savedAt?: string }} SiteSecret
 * @typedef {{ origin: string, name: string, savedAt?: string }} SiteSecretEntry
 * @typedef {{
 *   readDocument(target: { documentKey: string, binding: string }): Promise<unknown>,
 *   writeDocument(target: { documentKey: string, binding: string }, value: unknown): Promise<void>,
 * }} SiteSecretVault
 */

/** @param {unknown} name */
function secretName(name) {
  return typeof name === "string" && SECRET_NAME.test(name) ? name : undefined;
}

/** @param {unknown} value */
function secretValue(value) {
  return typeof value === "string" &&
    value.length >= 1 &&
    value.length <= MAX_VALUE_LENGTH &&
    !value.includes("\0")
    ? value
    : undefined;
}

/**
 * @param {unknown} value
 */
function savedAt(value) {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value))
    ? value
    : undefined;
}

/**
 * @param {unknown} document
 * @returns {SiteSecret[]}
 */
function parseDocument(document) {
  if (document === null) return [];
  if (
    !isRecord(document) ||
    document.version !== FORMAT_VERSION ||
    !Array.isArray(document.secrets) ||
    document.secrets.length > MAX_SECRETS
  )
    throw new SiteSecretError("Saved site secrets could not be read");
  return document.secrets.map((entry) => {
    const origin = isRecord(entry) ? siteOrigin(entry.origin) : undefined;
    const name = isRecord(entry) ? secretName(entry.name) : undefined;
    const value = isRecord(entry) ? secretValue(entry.value) : undefined;
    if (origin === undefined || name === undefined || value === undefined)
      throw new SiteSecretError("Saved site secrets could not be read");
    const saved = isRecord(entry) ? savedAt(entry.savedAt) : undefined;
    return saved === undefined ? { origin, name, value } : { origin, name, value, savedAt: saved };
  });
}

/**
 * @param {{ vault: SiteSecretVault }} options
 */
function createSiteSecrets({ vault }) {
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

  async function read() {
    return parseDocument(await vault.readDocument(TARGET));
  }

  /**
   * @param {{ origin: unknown, name: unknown, value: unknown }} input
   */
  async function save(input) {
    const origin = siteOrigin(input?.origin);
    const name = secretName(input?.name);
    const value = secretValue(input?.value);
    if (origin === undefined) throw new SiteSecretError("The site for this secret is not valid");
    if (name === undefined) throw new SiteSecretError("The secret's name is not valid");
    if (value === undefined)
      throw new SiteSecretError(`A secret is 1 to ${MAX_VALUE_LENGTH} characters`);
    return exclusive(async () => {
      const kept = (await read()).filter(
        (secret) => !(secret.origin === origin && secret.name === name)
      );
      if (kept.length >= MAX_SECRETS)
        throw new SiteSecretError(`Arden keeps at most ${MAX_SECRETS} site secrets`);
      const secrets = [...kept, { origin, name, value, savedAt: new Date().toISOString() }];
      await vault.writeDocument(TARGET, { version: FORMAT_VERSION, secrets });
    });
  }

  /**
   * @param {string} origin
   * @returns {Promise<string[]>}
   */
  function names(origin) {
    const bound = siteOrigin(origin);
    if (bound === undefined) return Promise.resolve([]);
    return exclusive(async () =>
      (await read()).filter((secret) => secret.origin === bound).map((secret) => secret.name)
    );
  }

  /**
   * @param {{ pageOrigin: string, name: string }} input
   * @returns {Promise<string | undefined>}
   */
  function resolve({ pageOrigin, name }) {
    return exclusive(async () => {
      const secret = (await read()).find(
        (candidate) => candidate.name === name && originMatches(candidate.origin, pageOrigin)
      );
      return secret?.value;
    });
  }

  /**
   * @returns {Promise<SiteSecretEntry[]>}
   */
  function list() {
    return exclusive(async () =>
      (await read()).map((secret) =>
        secret.savedAt === undefined
          ? { origin: secret.origin, name: secret.name }
          : { origin: secret.origin, name: secret.name, savedAt: secret.savedAt }
      )
    );
  }

  /**
   * @param {{ origin: unknown, name: unknown }} input
   * @returns {Promise<boolean>}
   */
  function remove(input) {
    const origin = siteOrigin(input?.origin);
    const name = secretName(input?.name);
    if (origin === undefined || name === undefined) return Promise.resolve(false);
    return exclusive(async () => {
      const secrets = await read();
      const kept = secrets.filter((secret) => !(secret.origin === origin && secret.name === name));
      if (kept.length === secrets.length) return false;
      await vault.writeDocument(TARGET, { version: FORMAT_VERSION, secrets: kept });
      return true;
    });
  }

  /**
   * @param {string} origin
   * @returns {Promise<string[]>}
   */
  function values(origin) {
    const bound = siteOrigin(origin);
    if (bound === undefined) return Promise.resolve([]);
    return exclusive(async () =>
      (await read()).filter((secret) => secret.origin === bound).map((secret) => secret.value)
    );
  }

  return Object.freeze({ save, names, resolve, values, list, remove });
}

/**
 * @param {string} text
 * @param {readonly string[]} secrets
 */
function redactSecrets(text, secrets) {
  let redacted = text;
  for (const secret of [...secrets].sort((left, right) => right.length - left.length)) {
    if (secret.length > 0) redacted = redacted.split(secret).join("[saved secret]");
  }
  return redacted;
}

module.exports = {
  SITE_SECRETS_DOCUMENT_KEY,
  createSiteSecrets,
  originMatches,
  redactSecrets
};
