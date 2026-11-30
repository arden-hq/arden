const { redactSecrets } = require("./site-secrets.cjs");
const { record } = require("./browser-tool-fields.cjs");

/**
 * @param {unknown} value
 * @param {readonly string[]} secrets
 * @returns {unknown}
 */
function redactValue(value, secrets) {
  if (typeof value === "string") return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  const input = record(value);
  return input ? redactRecord(input, secrets) : value;
}

/**
 * @param {Record<string, unknown>} input
 * @param {readonly string[]} secrets
 * @returns {Record<string, unknown>}
 */
function redactRecord(input, secrets) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, item] of Object.entries(input)) {
    const base = redactSecrets(key, secrets);
    let target = base;
    let suffix = 2;
    while (Object.prototype.hasOwnProperty.call(out, target)) {
      target = `${base} (${suffix})`;
      suffix += 1;
    }
    Object.defineProperty(out, target, {
      value: redactValue(item, secrets),
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  return out;
}

module.exports = { redactRecord, redactValue };
