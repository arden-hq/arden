const STD_READ_KIND = Object.freeze({ ok: "ok" });

/**
 * @template {{ kind: string }} T
 * @param {T} result
 * @returns {result is Extract<T, { kind: "ok" }>}
 */
function isStdReadOk(result) {
  return result.kind === STD_READ_KIND.ok;
}

module.exports = { isStdReadOk };
