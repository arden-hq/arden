const { fieldOf } = require("./unknown.cjs");
const { ERROR_NAME } = require("./error-name-values.cjs");
const { CONTENT_TYPE } = require("./http-values.cjs");

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** @param {unknown} input */
function normalizeApiRequest(input) {
  const rawMethod = fieldOf(input, "method");
  const method = typeof rawMethod === "string" ? rawMethod.toUpperCase() : "GET";
  if (!ALLOWED_METHODS.has(method)) throw new Error(`Unsupported API method: ${method}`);

  const rawPath = fieldOf(input, "path");
  const requestPath = typeof rawPath === "string" ? rawPath : "";
  if (!requestPath.startsWith("/") || requestPath.startsWith("//") || requestPath.includes("\\")) {
    throw new Error("API path must be relative to the local service");
  }

  const body = fieldOf(input, "body");
  const timeout = fieldOf(input, "timeout");
  return {
    method,
    path: requestPath,
    body: typeof body === "string" ? body : undefined,
    timeout: Number.isFinite(timeout) ? Number(timeout) : 30_000
  };
}

/** @param {{ serverUrl: string }} connection @param {string} requestPath */
function serviceUrl(connection, requestPath) {
  const base = new URL(connection.serverUrl);
  const target = new URL(requestPath, base);
  if (target.origin !== base.origin) {
    throw new Error("API path must stay on the local service origin");
  }
  return target;
}

/** @param {{ capability: string }} connection @param {string | undefined} body */
function apiHeaders(connection, body) {
  /** @type {Record<string, string>} */
  const headers = { "x-arden-local-capability": connection.capability };
  if (body !== undefined) headers["Content-Type"] = CONTENT_TYPE.json;
  return headers;
}

/** @param {unknown} error @param {{ method: string, path: string }} request */
function apiNetworkErrorResponse(error, request) {
  const name = fieldOf(error, "name");
  const aborted = name === ERROR_NAME.abortError || name === ERROR_NAME.timeoutError;
  return {
    ok: false,
    status: aborted ? 504 : 503,
    statusText: aborted ? "Gateway Timeout" : "Service Unavailable",
    contentType: CONTENT_TYPE.textPlain,
    data: null,
    text: aborted
      ? `Request timed out for ${request.method} ${request.path}`
      : "Arden's local service is restarting"
  };
}

/** @type {Record<string, string | undefined>} */
const FAILURE_TEXT = {
  storage_failed: "Arden couldn't open its local data.",
  data_newer: "A newer Arden last opened this data. Install the newest Arden to open it.",
  schema_convert_failed:
    "Arden couldn't update your data to this version. The update was rolled back, so your data is unchanged. Contact support."
};

/** @type {Record<string, string | undefined>} */
const SERVICE_STATE_TEXT = {
  starting: "Arden's local service is starting (it may be updating its data)",
  restarting: "Arden's local service is restarting",
  failed: "Arden's local service could not start"
};

/** @param {{ status: string, reason: string | null } | null | undefined} state */
function serviceUnavailableResponse(state) {
  const serviceText =
    SERVICE_STATE_TEXT[state?.status ?? ""] ?? "Arden's local service is not running";
  const text = FAILURE_TEXT[state?.reason ?? ""] ?? serviceText;
  return {
    ok: false,
    status: 503,
    statusText: "Service Unavailable",
    contentType: CONTENT_TYPE.textPlain,
    data: null,
    text
  };
}

module.exports = {
  apiHeaders,
  apiNetworkErrorResponse,
  normalizeApiRequest,
  serviceUnavailableResponse,
  serviceUrl
};
