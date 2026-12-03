const { errorText, isRecord } = require("./unknown.cjs");
const { cutText } = require("./vendor/std.cjs");

const STARTUP_PHASE = Object.freeze({
  schemaConversionStarted: "schema_conversion_started",
  schemaMigration: "schema_migration",
  httpReady: "http_ready"
});
const OPERATIONAL_EVENT_CODE = Object.freeze({
  deliveryUnroutable: "delivery.unroutable",
  deliveryRetryScheduled: "delivery.retry_scheduled",
  deliveryRerouted: "delivery.rerouted",
  automationFiringDeferred: "automation.firing_deferred",
  storageSchemaDrift: "storage.schema_drift"
});
const STARTUP_PHASES = new Set([
  "server_open_started",
  "schema_conversion_started",
  "schema_migration",
  "schema_ready",
  "recovery_ready",
  "persistence_ready",
  "wiki_open_started",
  "wiki_repository_opened",
  "wiki_foundation_ready",
  "wiki_ready",
  "revision_storage_ready",
  "revision_lock_acquired",
  "revision_initialized",
  "revision_recovered",
  "revision_ref_checked",
  "tools_ready",
  "services_ready",
  "automation_seeds_ready",
  "automation_wiki_ready",
  "automation_space_jobs_ready",
  "automation_recovery_ready",
  "automation_worker_started",
  "automation_ready",
  "http_ready"
]);

/** @typedef {import("@arden-hq/protocol/daemon").OperationalEventMessage} OperationalEventMessage */
/** @type {Promise<(message: unknown) => OperationalEventMessage> | null} */
let operationalDecoder = null;
function loadOperationalDecoder() {
  operationalDecoder ??= import("@arden-hq/protocol/daemon").then(
    (daemon) => daemon.daemonDecoders.operationalEventMessage
  );
  return operationalDecoder;
}

/** @param {unknown} message */
function isOperationalFrame(message) {
  return isRecord(message) && message.type === "operational_event";
}

/** @param {unknown} cause */
function decodeFailureDetail(cause) {
  const text = errorText(cause);
  return cutText(text, 600);
}

/** @param {Record<string, unknown>} event */
function operationalEventKey(event) {
  switch (event.code) {
    case OPERATIONAL_EVENT_CODE.deliveryUnroutable:
      return `incident:${event.incidentId}`;
    case OPERATIONAL_EVENT_CODE.deliveryRetryScheduled:
    case OPERATIONAL_EVENT_CODE.deliveryRerouted:
      return `${event.code}:${event.deliveryId}:${event.attempt}`;
    case OPERATIONAL_EVENT_CODE.automationFiringDeferred:
      return `queue:${event.queueId}:${event.nextAttemptAt}`;
    case OPERATIONAL_EVENT_CODE.storageSchemaDrift:
      return `schema:${event.objectType}:${event.objectName}`;
    default:
      return null;
  }
}

/** @param {unknown} message */
function daemonCredentialRequest(message) {
  if (
    !isRecord(message) ||
    message.type !== "credential_request" ||
    typeof message.requestId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(message.requestId) ||
    typeof message.forceRefresh !== "boolean"
  )
    return null;
  return { requestId: message.requestId, forceRefresh: message.forceRefresh };
}

/** @param {unknown} message @returns {boolean | null} */
function daemonKeepAwake(message) {
  if (!isRecord(message) || message.type !== "keep_awake" || typeof message.hold !== "boolean")
    return null;
  return message.hold;
}

/**
 * @param {unknown} message
 * @returns {string | null}
 */
function daemonLoginPath(message) {
  if (!isRecord(message) || message.type !== "login_path") return null;
  const { path } = message;
  if (typeof path !== "string" || path.length < 1 || path.length > 16_384) return null;
  if (/[\0\r\n]/.test(path)) return null;
  return path;
}

/**
 * @param {unknown} message
 * @returns {import("./computer-cursor-overlay.ts").ComputerCursorSignal | null}
 */
function daemonComputerCursor(message) {
  if (!isRecord(message) || message.type !== "computer_cursor" || !isRecord(message.event))
    return null;
  const { event } = message;
  if (event.kind === "hide") return { kind: "hide" };
  if (
    event.kind === "move" &&
    typeof event.x === "number" &&
    Number.isFinite(event.x) &&
    typeof event.y === "number" &&
    Number.isFinite(event.y) &&
    typeof event.label === "string" &&
    typeof event.click === "boolean"
  ) {
    return {
      kind: "move",
      x: event.x,
      y: event.y,
      label: event.label.slice(0, 120),
      click: event.click
    };
  }
  return null;
}

/**
 * @param {unknown} message
 * @param {{ onKeepAwake: (hold: boolean) => void, onLoginPath: (path: string) => void, onComputerCursor?: (signal: import("./computer-cursor-overlay.ts").ComputerCursorSignal) => void }} handlers
 */
function deliverHostSignal(message, { onKeepAwake, onLoginPath, onComputerCursor }) {
  const hold = daemonKeepAwake(message);
  if (hold !== null) onKeepAwake(hold);
  const loginPath = daemonLoginPath(message);
  if (loginPath !== null) onLoginPath(loginPath);
  const cursor = daemonComputerCursor(message);
  if (cursor !== null) onComputerCursor?.(cursor);
  return hold !== null || loginPath !== null || cursor !== null;
}

/** @param {unknown} message */
function daemonStartupPhase(message) {
  if (
    !isRecord(message) ||
    message.type !== "startup_phase" ||
    typeof message.phase !== "string" ||
    !STARTUP_PHASES.has(message.phase) ||
    typeof message.elapsedMs !== "number" ||
    !Number.isSafeInteger(message.elapsedMs) ||
    message.elapsedMs < 0 ||
    message.elapsedMs > 1_200_000
  )
    return null;
  const phase = { phase: message.phase, daemonElapsedMs: message.elapsedMs };
  if (message.phase !== STARTUP_PHASE.schemaMigration) return phase;
  const migration = schemaMigration(message.migration);
  return migration === null ? null : { ...phase, migration };
}

const MIGRATION_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * @param {unknown} message
 * @returns {{ step: number, total: number, name: string } | null}
 */
function schemaMigration(message) {
  if (
    !isRecord(message) ||
    typeof message.step !== "number" ||
    typeof message.total !== "number" ||
    !Number.isSafeInteger(message.step) ||
    !Number.isSafeInteger(message.total) ||
    message.step < 1 ||
    message.total < message.step ||
    message.total > 10_000 ||
    typeof message.name !== "string" ||
    !MIGRATION_NAME.test(message.name)
  )
    return null;
  return { step: message.step, total: message.total, name: message.name };
}

const PROVIDER_ROUTE = /^[a-z][a-z0-9_]{0,63}$/;

/** @typedef {{ ok: true, route: string } | { ok: false, route: string, detail: string }} ProviderChange */
/** @param {unknown} message @returns {ProviderChange | null} */
function daemonProviderChange(message) {
  if (
    !isRecord(message) ||
    typeof message.route !== "string" ||
    !PROVIDER_ROUTE.test(message.route)
  )
    return null;
  if (message.type === "provider_changed") return { ok: true, route: message.route };
  if (message.type === "provider_change_failed" && typeof message.detail === "string")
    return { ok: false, route: message.route, detail: decodeFailureDetail(message.detail) };
  return null;
}

/** @param {unknown} value @returns {{ accessToken: string, accountId?: string } | null} */
function brokerCredential(value) {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    typeof value.accessToken !== "string" ||
    value.accessToken.length === 0 ||
    (value.accountId !== undefined &&
      (typeof value.accountId !== "string" || value.accountId.length === 0))
  )
    throw new TypeError("The credential broker returned an invalid credential");
  return {
    accessToken: value.accessToken,
    ...(value.accountId === undefined ? {} : { accountId: value.accountId })
  };
}

/** @param {unknown} value */
function requireGoogleOAuthClient(value) {
  if (
    !isRecord(value) ||
    typeof value.clientId !== "string" ||
    value.clientId.trim() !== value.clientId ||
    value.clientId.length === 0 ||
    value.clientId.length > 512 ||
    (value.clientSecret !== undefined &&
      (typeof value.clientSecret !== "string" ||
        value.clientSecret.trim() !== value.clientSecret ||
        value.clientSecret.length === 0 ||
        value.clientSecret.length > 512)) ||
    !Object.keys(value).every((key) => ["clientId", "clientSecret"].includes(key))
  )
    throw new TypeError("googleOAuthClient is invalid");
  return value;
}

module.exports = {
  STARTUP_PHASE,
  brokerCredential,
  daemonCredentialRequest,
  daemonProviderChange,
  daemonStartupPhase,
  decodeFailureDetail,
  deliverHostSignal,
  isOperationalFrame,
  loadOperationalDecoder,
  operationalEventKey,
  requireGoogleOAuthClient
};
