/**
 * @template {{ kind: string }} T
 * @param {T} result
 * @returns {result is Extract<T, { kind: "ok" }>}
 */
function isStdReadOk(result) {
  return result.kind === "ok";
}

module.exports = { isStdReadOk };
