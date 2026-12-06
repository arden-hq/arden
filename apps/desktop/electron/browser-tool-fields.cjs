const { BrowserToolHostError } = require("./browser-tool-errors.cjs");
const { isOneOf, isRecord } = require("./unknown.cjs");

const PROFILE_REF = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TAB_REF = /^[A-Za-z0-9_-]{1,128}$/;
const NODE_REF = /^@e[1-9][0-9]*$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_NAME = /^[a-z][a-z0-9_]{0,47}$/;
const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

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

/** @param {unknown} value @param {string} name */
function optionalBoolean(value, name) {
  return value === undefined ? undefined : boolean(value, name);
}

const SNAPSHOT_MODE = Object.freeze({ interactive: "interactive", text: "text" });
const SETTLE_MODE = Object.freeze({ none: "none", load: "load", auto: "auto" });
const SETTLE_MODES = new Set(Object.values(SETTLE_MODE));

/**
 * @typedef {{
 *   mode: "interactive" | "text",
 *   scope?: string,
 *   depth?: number,
 *   maxChars: number,
 *   settle?: "none" | "load" | "auto",
 *   fallbackUnscoped?: boolean,
 *   previousUrl?: string,
 * }} AfterSnapshot
 */

/** @param {unknown} value @returns {AfterSnapshot | undefined} */
function parseAfterSnapshot(value) {
  if (value === undefined) return undefined;
  const input = record(value);
  if (!input) throw new BrowserToolHostError("invalid_browser_request", "Invalid after snapshot");
  if (input.mode !== SNAPSHOT_MODE.interactive && input.mode !== SNAPSHOT_MODE.text) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser snapshot mode");
  }
  const scope = optionalString(input.scope, "browser snapshot scope", { max: 1_000 });
  const depth =
    input.depth === undefined ? undefined : integer(input.depth, "browser snapshot depth", 0, 20);
  if (input.mode === SNAPSHOT_MODE.text && (scope !== undefined || depth !== undefined)) {
    throw new BrowserToolHostError(
      "invalid_browser_request",
      "Text snapshots do not accept scope or depth"
    );
  }
  const maxChars = integer(input.maxChars, "browser output bound", 1_000, 50_000);
  const settle = optionalString(input.settle, "browser settle mode", { max: 8 });
  if (settle !== undefined && !isOneOf(SETTLE_MODES, settle)) {
    throw new BrowserToolHostError("invalid_browser_request", "Invalid browser settle mode");
  }
  const fallbackUnscoped = optionalBoolean(input.fallbackUnscoped, "fallback unscoped flag");
  const previousUrl = optionalString(input.previousUrl, "previous URL", { max: 4_096 });
  return {
    mode: input.mode,
    ...(scope === undefined ? {} : { scope }),
    ...(depth === undefined ? {} : { depth }),
    maxChars,
    ...(settle === undefined ? {} : { settle }),
    ...(fallbackUnscoped === undefined ? {} : { fallbackUnscoped }),
    ...(previousUrl === undefined ? {} : { previousUrl })
  };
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
  SETTLE_MODE,
  SNAPSHOT_MODE,
  TAB_REF,
  boolean,
  exactOrigin,
  integer,
  optionalBoolean,
  optionalString,
  parseAfterSnapshot,
  record,
  string
};
