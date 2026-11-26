const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");
const { URL_PROTOCOL } = require("./http-values.cjs");

const PROFILE_REF = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TAB_REF = /^[A-Za-z0-9_-]{1,128}$/;
const NODE_REF = /^@e[1-9][0-9]*$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_NAME = /^[a-z][a-z0-9_]{0,47}$/;
const HTTP_PROTOCOLS = new Set([URL_PROTOCOL.http, URL_PROTOCOL.https]);

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function record(value) {
  return isRecord(value) && !Array.isArray(value) ? value : null;
}

/** @typedef {{ min?: number, max?: number, pattern?: RegExp | null }} StringBounds */

/** @param {unknown} value @param {string} name @param {StringBounds} [bounds] @returns {string} */
function string(value, name, { min = 1, max = 50_000, pattern = null } = {}) {
  if (
    typeof value !== "string" ||
    value.length < min ||
    value.length > max ||
    (pattern && !pattern.test(value))
  ) {
    throw new BrowserToolHostError("invalid_browser_request", `Invalid ${name}`);
  }
  return value;
}

/** @param {unknown} value @param {string} name @param {StringBounds} [options] */
function optionalString(value, name, options) {
  return value === undefined ? undefined : string(value, name, options);
}

/** @param {unknown} value @param {string} name @param {number} minimum @param {number} maximum */
function integer(value, name, minimum, maximum) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BrowserToolHostError("invalid_browser_request", `Invalid ${name}`);
  }
  return value;
}

/** @param {unknown} value @param {string} name */
function boolean(value, name) {
  if (typeof value !== "boolean") {
    throw new BrowserToolHostError("invalid_browser_request", `Invalid ${name}`);
  }
  return value;
}

/** @param {unknown} value */
function exactOrigin(value) {
  const input = string(value, "browser origin", { max: 2_048 });
  try {
    const url = new URL(input);
    if (!isOneOf(HTTP_PROTOCOLS, url.protocol) || url.origin !== input) throw new Error();
    return input;
  } catch {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser origin");
  }
}

module.exports = {
  NODE_REF,
  PROFILE_REF,
  REQUEST_ID,
  SECRET_NAME,
  TAB_REF,
  boolean,
  exactOrigin,
  integer,
  optionalString,
  record,
  string
};
