const { isSecureServerUrl } = require("./vendor/std.cjs");

const SITE_SECRETS_DOCUMENT_KEY = "site-secrets";
const TARGET = Object.freeze({
  documentKey: SITE_SECRETS_DOCUMENT_KEY,
  binding: "site-secrets.v1"
});
const FORMAT_VERSION = 1;
const MAX_SECRETS = 64;
const MAX_VALUE_LENGTH = 4_096;
const MAX_USER_NAME_LENGTH = 256;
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
 * @typedef {{ origin: string, name: string, value: string, userName?: string, savedAt?: string }} SiteSecret
 * @typedef {{ origin: string, name: string, userName?: string, savedAt?: string }} SiteSecretEntry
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
 * The sign-in name typed with a password. It is not secret, so the list returns it.
 * Blank means none; anything else that is not one line of text is refused.
 * @param {unknown} value
 * @returns {string | undefined | null} the user name, undefined for none, null when not valid
 */
function userName(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length <= MAX_USER_NAME_LENGTH && !/[\u0000-\u001f\u007f]/.test(trimmed)
    ? trimmed
    : null;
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
    const user = isRecord(entry) ? userName(entry.userName) : undefined;
    if (user === null) throw new SiteSecretError("Saved site secrets could not be read");
    const saved = isRecord(entry) ? savedAt(entry.savedAt) : undefined;
    return withOptional({ origin, name, value }, user, saved);
  });
}

/**
 * @template {object} T
 * @param {T} base
 * @param {string | undefined} user
 * @param {string | undefined} saved
 * @returns {T & { userName?: string, savedAt?: string }}
 */
function withOptional(base, user, saved) {
  return {
    ...base,
    ...(user === undefined ? {} : { userName: user }),
    ...(saved === undefined ? {} : { savedAt: saved })
  };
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
   * Saves a password, or changes a saved one. Without a value, the saved value stays as it is
   * and only the user name changes; that needs a saved password to change. Without a user name
   * the saved one stays; an empty one removes it. With `onlyNew` (a password added by hand),
   * a site that already has a secret under that name keeps it, and the answer is "exists";
   * without it (the agent's card asking again), a new value replaces the saved one.
   * @param {{ origin: unknown, name: unknown, value?: unknown, userName?: unknown, onlyNew?: unknown }} input
   * @returns {Promise<"saved" | "exists">}
   */
  async function save(input) {
    const origin = siteOrigin(input?.origin);
    const name = secretName(input?.name);
    const keepsValue = input?.value === undefined;
    const value = keepsValue ? undefined : secretValue(input?.value);
    const keepsUser = input?.userName === undefined;
    const user = userName(input?.userName);
    if (origin === undefined) throw new SiteSecretError("The site for this secret is not valid");
    if (name === undefined) throw new SiteSecretError("The secret's name is not valid");
    if (!keepsValue && value === undefined)
      throw new SiteSecretError(`A secret is 1 to ${MAX_VALUE_LENGTH} characters`);
    if (user === null)
      throw new SiteSecretError(
        `A user name is 1 line of up to ${MAX_USER_NAME_LENGTH} characters`
      );
    return exclusive(async () => {
      const secrets = await read();
      const same = (/** @type {SiteSecret} */ secret) =>
        secret.origin === origin && secret.name === name;
      const current = secrets.find(same);
      if (current !== undefined && input?.onlyNew === true) return "exists";
      const kept = secrets.filter((secret) => !same(secret));
      if (value === undefined && current === undefined)
        throw new SiteSecretError("There is no saved secret to change");
      if (kept.length >= MAX_SECRETS)
        throw new SiteSecretError(`Arden keeps at most ${MAX_SECRETS} site secrets`);
      const nextUser = keepsUser ? current?.userName : user;
      const next =
        value === undefined && current !== undefined
          ? withOptional({ origin, name, value: current.value }, nextUser, current.savedAt)
          : withOptional(
              { origin, name, value: /** @type {string} */ (value) },
              nextUser,
              new Date().toISOString()
            );
      // A changed password keeps its place in the list; a new one goes last.
      const written =
        current === undefined
          ? [...kept, next]
          : secrets.map((secret) => (same(secret) ? next : secret));
      await vault.writeDocument(TARGET, { version: FORMAT_VERSION, secrets: written });
      return "saved";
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
        withOptional({ origin: secret.origin, name: secret.name }, secret.userName, secret.savedAt)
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

  /**
   * One saved password, by its exact site and name. Main process only: the owner asked to see it
   * in Settings.
   * @param {{ origin: unknown, name: unknown }} input
   * @returns {Promise<string | undefined>}
   */
  function valueOf(input) {
    const origin = siteOrigin(input?.origin);
    const name = secretName(input?.name);
    if (origin === undefined || name === undefined) return Promise.resolve(undefined);
    return exclusive(
      async () =>
        (await read()).find((secret) => secret.origin === origin && secret.name === name)?.value
    );
  }

  return Object.freeze({ save, names, resolve, values, list, remove, valueOf });
}

/**
 * Where any of the secrets appears in the text: sorted [start, end) ranges, overlaps merged.
 * The one search behind every scrub: the browser's after Arden types a password, and the
 * engine's over what the model reads (`vault-host.cjs`).
 * @param {string} text
 * @param {readonly string[]} secrets
 * @returns {[number, number][]}
 */
function secretRanges(text, secrets) {
  /** @type {[number, number][]} */
  const found = [];
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    for (let at = text.indexOf(secret); at >= 0; at = text.indexOf(secret, at + 1))
      found.push([at, at + secret.length]);
  }
  found.sort((left, right) => left[0] - right[0]);
  /** @type {[number, number][]} */
  const merged = [];
  for (const [from, to] of found) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/**
 * @param {string} text
 * @param {readonly string[]} secrets
 */
function redactSecrets(text, secrets) {
  let redacted = "";
  let at = 0;
  for (const [from, to] of secretRanges(text, secrets)) {
    redacted += `${text.slice(at, from)}[saved secret]`;
    at = to;
  }
  return `${redacted}${text.slice(at)}`;
}

module.exports = {
  SITE_SECRETS_DOCUMENT_KEY,
  createSiteSecrets,
  originMatches,
  redactSecrets,
  secretRanges
};
