import { CONTENT_TYPE } from "./http-values.cjs";
import { fieldOf } from "./unknown.cjs";

const ERROR_NAME = { abortError: "AbortError", timeoutError: "TimeoutError" } as const;
type TimeoutErrorName = (typeof ERROR_NAME)[keyof typeof ERROR_NAME];

const ALLOWED_METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export interface NormalizedApiRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string | undefined;
  readonly timeout: number;
}

export function normalizeApiRequest(input: unknown): NormalizedApiRequest {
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

export function serviceUrl(connection: { serverUrl: string }, requestPath: string): URL {
  const base = new URL(connection.serverUrl);
  const target = new URL(requestPath, base);
  if (target.origin !== base.origin) {
    throw new Error("API path must stay on the local service origin");
  }
  return target;
}

export function apiHeaders(
  connection: { capability: string },
  body: string | undefined
): Record<string, string> {
  const headers: Record<string, string> = { "x-arden-local-capability": connection.capability };
  if (body !== undefined) headers["Content-Type"] = CONTENT_TYPE.json;
  return headers;
}

function isTimeoutErrorName(value: unknown): value is TimeoutErrorName {
  return value === ERROR_NAME.abortError || value === ERROR_NAME.timeoutError;
}

export function apiNetworkErrorResponse(
  error: unknown,
  request: { method: string; path: string }
): {
  ok: false;
  status: number;
  statusText: string;
  contentType: string;
  data: null;
  text: string;
} {
  const aborted = isTimeoutErrorName(fieldOf(error, "name"));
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

const FAILURE_TEXT: Readonly<Record<string, string | undefined>> = {
  storage_failed: "Arden couldn't open its local data.",
  data_newer: "A newer Arden last opened this data. Install the newest Arden to open it.",
  schema_convert_failed:
    "Arden couldn't update your data to this version. The update was rolled back, so your data is unchanged. Contact support."
};

const SERVICE_STATE_TEXT: Readonly<Record<string, string | undefined>> = {
  starting: "Arden's local service is starting (it may be updating its data)",
  restarting: "Arden's local service is restarting",
  failed: "Arden's local service could not start"
};

export function serviceUnavailableResponse(
  state: { status: string; reason: string | null } | null | undefined
): {
  ok: false;
  status: number;
  statusText: string;
  contentType: string;
  data: null;
  text: string;
} {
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
