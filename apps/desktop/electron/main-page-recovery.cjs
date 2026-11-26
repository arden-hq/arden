const { PROCESS_GONE_REASON } = require("./process-gone-values.cjs");

const RELOAD_INTERVAL_MS = 30_000;

/** @param {string} reason Electron's `render-process-gone` reason */
function reloadsAfterGone(reason) {
  return reason !== PROCESS_GONE_REASON.cleanExit;
}

function createReloadThrottle() {
  let last = Number.NEGATIVE_INFINITY;
  return {
    reserve() {
      const at = Date.now();
      const next = Math.max(at, last + RELOAD_INTERVAL_MS);
      last = next;
      return next - at;
    }
  };
}

module.exports = { reloadsAfterGone, createReloadThrottle };
