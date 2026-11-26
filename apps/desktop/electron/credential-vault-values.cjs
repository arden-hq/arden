const { parseJsonText } = require("./unknown.cjs");

const KEY_REACH = Object.freeze({ all: "all", remote: "remote" });
const MAX_JSON_DEPTH = 16;
const MAX_JSON_NODES = 10_000;
const MAX_JSON_STRING = 65_536;
const MAX_JSON_ENTRIES = 1_024;
const MAX_JSON_KEY = 256;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** @param {unknown} value @param {{ nodes: number }} budget @param {number} depth @param {() => Error} fail */
function validateJson(value, budget, depth, fail) {
  budget.nodes += 1;
  if (budget.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) throw fail();
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw fail();
    return;
  }
  if (typeof value === "string") {
    if (value.length > MAX_JSON_STRING) throw fail();
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_JSON_ENTRIES) throw fail();
    for (const item of value) validateJson(item, budget, depth + 1, fail);
    return;
  }
  if (!isPlainObject(value)) throw fail();
  const entries = Object.entries(value);
  if (entries.length > MAX_JSON_ENTRIES) throw fail();
  for (const [key, item] of entries) {
    if (key.length > MAX_JSON_KEY) throw fail();
    validateJson(item, budget, depth + 1, fail);
  }
}

/** @param {unknown} value @param {() => Error} fail @returns {unknown} */
function cloneJson(value, fail) {
  try {
    return parseJsonText(JSON.stringify(value));
  } catch {
    throw fail();
  }
}

module.exports = { KEY_REACH, cloneJson, isPlainObject, validateJson };
