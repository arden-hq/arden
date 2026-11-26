const { isRecord } = require("./unknown.cjs");
const { clipLine, cutText } = require("./vendor/std.cjs");

const READY_KIND = Object.freeze({ ready: "ready", failure: "failure" });

const MAX_LOG_LINE_LENGTH = 16_384;

const EXPECTED_DAEMON_HANDSHAKE = Object.freeze({
  daemonVersion: "1.0.0",
  protocolVersion: 1,
  schemaVersion: 1,
  capabilities: Object.freeze({
    httpApi: true,
    sessionEvents: true,
    automationEvents: true
  })
});

/** @typedef {"start_failed" | "start_timeout" | "crashed" | "storage_failed" | "data_newer" | "schema_convert_failed" | "incompatible_daemon"} LaunchFailureReason */

/**
 * @param {unknown} message
 * @param {string} appVersion
 * @returns {{ kind: "ready", serverUrl: string } | { kind: "failure", reason: LaunchFailureReason, detail: string } | null}
 */
function daemonReady(message, appVersion) {
  if (!isRecord(message) || message.type !== "ready") return null;
  const capabilities = message.capabilities;

  if (
    message.appVersion !== appVersion ||
    message.daemonVersion !== EXPECTED_DAEMON_HANDSHAKE.daemonVersion ||
    message.protocolVersion !== EXPECTED_DAEMON_HANDSHAKE.protocolVersion ||
    message.schemaVersion !== EXPECTED_DAEMON_HANDSHAKE.schemaVersion ||
    !isRecord(capabilities) ||
    capabilities.httpApi !== EXPECTED_DAEMON_HANDSHAKE.capabilities.httpApi ||
    capabilities.sessionEvents !== EXPECTED_DAEMON_HANDSHAKE.capabilities.sessionEvents ||
    capabilities.automationEvents !== EXPECTED_DAEMON_HANDSHAKE.capabilities.automationEvents ||
    Object.keys(capabilities).length !== 3 ||
    message.hostname !== "127.0.0.1" ||
    typeof message.port !== "number" ||
    !Number.isInteger(message.port) ||
    message.port < 1 ||
    message.port > 65_535 ||
    typeof message.serverUrl !== "string"
  ) {
    return {
      kind: READY_KIND.failure,
      reason: "incompatible_daemon",
      detail: "Arden's desktop and local server compatibility handshake did not match"
    };
  }

  try {
    const url = new URL(message.serverUrl);
    if (url.href !== `http://127.0.0.1:${message.port}/`) {
      return {
        kind: READY_KIND.failure,
        reason: "incompatible_daemon",
        detail: "Arden's local server returned an invalid ready address"
      };
    }
    return { kind: READY_KIND.ready, serverUrl: url.href };
  } catch {
    return {
      kind: READY_KIND.failure,
      reason: "incompatible_daemon",
      detail: "Arden's local server returned an invalid ready address"
    };
  }
}

/**
 * @param {unknown} message
 * @returns {{ reason: LaunchFailureReason, detail: string | null } | null}
 */
function daemonStartFailure(message) {
  if (!isRecord(message) || message.type !== "error") return null;
  const detail = diagnosticDetail(message.detail);
  switch (message.code) {
    case "storage_failed":
      return { reason: "storage_failed", detail };
    case "data_newer":
      return { reason: "data_newer", detail };
    case "schema_convert_failed":
      return { reason: "schema_convert_failed", detail };
    case "start_failed":
      return { reason: "start_failed", detail };
    case "invalid_start":
    case "incompatible_daemon":
      return { reason: "incompatible_daemon", detail };
    default:
      return { reason: "start_failed", detail };
  }
}

/** @param {unknown} value @returns {string | null} */
function diagnosticDetail(value) {
  if (typeof value !== "string") return null;
  const detail = clipLine(value.replace(/[\u0000-\u001f\u007f]+/g, " "), 500);
  return detail === "" ? null : detail;
}

/**
 * @template {string} S
 * @param {NodeJS.ReadableStream | null | undefined} stream
 * @param {S} source
 * @param {(source: S, line: string) => void} onLine
 * @returns {{ dispose(): void }}
 */
function captureOutput(stream, source, onLine) {
  if (stream === null || stream === undefined || typeof stream.on !== "function") {
    return Object.freeze({ dispose() {} });
  }
  let buffered = "";
  /** @param {string} line */
  const emit = (line) => {
    const message = line.replace(/\r$/, "");
    if (message !== "") onLine(source, cutText(message, MAX_LOG_LINE_LENGTH, { suffix: "" }));
  };
  /** @param {boolean} flush */
  const drain = (flush) => {
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) emit(line);
    while (buffered.length > MAX_LOG_LINE_LENGTH) {
      emit(buffered.slice(0, MAX_LOG_LINE_LENGTH));
      buffered = buffered.slice(MAX_LOG_LINE_LENGTH);
    }
    if (flush && buffered !== "") {
      emit(buffered);
      buffered = "";
    }
  };
  /** @param {unknown} chunk */
  const onData = (chunk) => {
    buffered += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    drain(false);
  };
  stream.on("data", onData);
  return Object.freeze({
    dispose() {
      stream.off?.("data", onData);
      drain(true);
    }
  });
}

module.exports = {
  EXPECTED_DAEMON_HANDSHAKE,
  READY_KIND,
  captureOutput,
  daemonReady,
  daemonStartFailure,
  diagnosticDetail
};
