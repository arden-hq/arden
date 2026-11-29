const { parseJsonText, readJsonBody } = require("./api-response.cjs");

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return value !== null && typeof value === "object";
}

/**
 * @template T
 * @param {ReadonlySet<T>} members
 * @param {unknown} value
 * @returns {value is T}
 */
function isOneOf(members, value) {
  return /** @type {ReadonlySet<unknown>} */ (members).has(value);
}

/**
 * @param {unknown} error
 * @param {string} key
 * @returns {unknown}
 */
function fieldOf(error, key) {
  if (error === null || (typeof error !== "object" && typeof error !== "function"))
    return undefined;
  return Reflect.get(error, key);
}

/**
 * @param {unknown} error
 * @returns {unknown}
 */
function errorMessage(error) {
  return fieldOf(error, "message") ?? error;
}

/**
 * @param {unknown} error
 * @param {string} [fallback]
 * @returns {string}
 */
function errorText(error, fallback) {
  if (error instanceof Error) return error.message;
  return fallback ?? String(error);
}

/**
 * @param {unknown} error
 * @returns {unknown}
 */
function errorCode(error) {
  return fieldOf(error, "code");
}

module.exports = {
  errorCode,
  errorText,
  fieldOf,
  errorMessage,
  isOneOf,
  isRecord,
  parseJsonText,
  readJsonBody
};
