/** @typedef {import("./ipc-payloads.cjs").ServiceReason} ServiceReason */
/** @type {ReadonlySet<ServiceReason>} */
const REASONS = new Set([
  "start_failed",
  "start_timeout",
  "crashed",
  "storage_failed",
  "data_newer",
  "schema_convert_failed",
  "incompatible_daemon"
]);

/**
 * @param {string} reason
 * @returns {reason is ServiceReason}
 */
const isServiceReason = (reason) => REASONS.has(/** @type {ServiceReason} */ (reason));

/** @typedef {import("./server-supervisor-config.cjs").ServerState} ServerState */
const MAX_DETAIL_CHARS = 500;

/**
 * @typedef {import("./ipc-payloads.cjs").ServiceState} ServiceState
 */

/**
 * @param {{
 *   publish: (state: Readonly<ServiceState>) => void,
 *   redact?: (detail: string) => string,
 * }} options
 */
function createServiceLifecycle({ publish, redact = (detail) => detail }) {
  /** @type {Readonly<ServiceState>} */
  let state = Object.freeze({
    revision: 0,
    status: "stopped",
    reason: null,
    detail: null,
    restartAttempt: 0,
    suspended: false,
    migration: null
  });
  /** @param {ServiceState} next */
  const update = (next) => {
    if (
      next.status === state.status &&
      next.reason === state.reason &&
      next.detail === state.detail &&
      next.restartAttempt === state.restartAttempt &&
      next.suspended === state.suspended &&
      next.migration?.step === state.migration?.step &&
      next.migration?.total === state.migration?.total &&
      next.migration?.name === state.migration?.name
    )
      return;
    state = Object.freeze({ ...next, revision: state.revision + 1 });
    publish(state);
  };
  return {
    getState: () => state,
    /** @param {Readonly<ServerState>} value */
    observe: (value) =>
      update({
        ...state,
        status: value.status,
        reason: value.reason !== null && isServiceReason(value.reason) ? value.reason : null,
        detail:
          typeof value.detail === "string" && value.detail !== ""
            ? redact(value.detail).slice(0, MAX_DETAIL_CHARS)
            : null,
        restartAttempt: Number.isSafeInteger(value.restartAttempt) ? value.restartAttempt : 0,
        migration:
          value.migration === undefined
            ? null
            : Object.freeze({
                step: value.migration.step,
                total: value.migration.total,
                name: value.migration.name
              })
      }),
    /** @param {boolean} suspended */
    suspend: (suspended) => update({ ...state, suspended })
  };
}

module.exports = { createServiceLifecycle };
