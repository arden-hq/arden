import { daemonClient } from "@/api/daemon";
import { decodeJsonText } from "@/lib/data/jsonText";
import { contextDecoders } from "@arden-hq/protocol/context";
import { healthDecoders, healthRoutes } from "@arden-hq/protocol/health";
import { userErrorText } from "@/lib/format/userErrorText";
import { isRecord } from "@arden-hq/std/json";

export class ApiError extends Error {
  readonly status: number;
  readonly data: unknown;
  readonly responseText: string;

  constructor(response: { status: number; data?: unknown; text?: string }) {
    super(errorMessageFromResponse(response));
    this.name = "ApiError";
    this.status = response.status;
    this.data = response.data ?? null;
    this.responseText = response.text ?? "";
  }
}

export function isApiStatus(error: unknown, ...statuses: readonly number[]): error is ApiError {
  return error instanceof ApiError && statuses.includes(error.status);
}

export function isApiRejection(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export interface HealthCheck {
  ok: boolean;
  error: string | null;
}

const DEFAULT_API_TIMEOUT_MS = 60_000;

const JSON_CONTENT_TYPE = /\bapplication\/(?:[\w.+-]+\+)?json\b/i;

function isJsonText(text: string): boolean {
  if (!text.startsWith("{") && !text.startsWith("[")) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null;
  } catch {
    return false;
  }
}

function isHtmlText(text: string): boolean {
  return /^<!doctype\s+html\b|^<html\b|^<[a-z]+[\s>]/i.test(text);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function errorMessageFromResponse(response: {
  status: number;
  data?: unknown;
  text?: string;
}): string {
  if (isRecord(response.data)) {
    const detail = nonEmptyString(response.data.detail);
    if (detail !== null) return detail;
    if (isRecord(response.data.detail)) {
      const nested = nonEmptyString(response.data.detail.message);
      if (nested !== null) return nested;
    }
    const message = nonEmptyString(response.data.message);
    if (message !== null) return message;
    const error = nonEmptyString(response.data.error);
    if (error !== null) return error;
    return `HTTP ${response.status}`;
  }
  const text = nonEmptyString(response.text);
  if (text !== null && !isJsonText(text) && !isHtmlText(text)) {
    return text;
  }
  return `HTTP ${response.status}`;
}

type ApiDecoder<T> = (value: unknown) => T;
type ApiRequestInit = Omit<RequestInit, "signal"> & {
  signal?: AbortSignal | null | undefined;
  timeout?: number | undefined;
};

export async function apiDecoded<T>(
  path: string,
  decode: ApiDecoder<T>,
  init: ApiRequestInit = {}
): Promise<T> {
  const response = await daemonClient().request(
    {
      path,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? init.body : undefined,
      timeout: init.timeout ?? DEFAULT_API_TIMEOUT_MS
    },
    init.signal ?? undefined
  );
  if (!response.ok) throw new ApiError(response);
  if (!JSON_CONTENT_TYPE.test(response.contentType)) {
    throw new Error(`Expected JSON from ${init.method ?? "GET"} ${path}`);
  }
  return decode(response.data);
}

export async function checkHealth(): Promise<HealthCheck> {
  try {
    const health = await apiDecoded(healthRoutes.status, healthDecoders.status, { timeout: 5_000 });
    return {
      ok: health.status === "ok",
      error: health.status === "ok" ? null : "Arden is still starting."
    };
  } catch (error) {
    return {
      ok: false,
      error: userErrorText(error, "Arden isn’t answering right now.")
    };
  }
}

const COMPACT_TIMEOUT_MS = 600_000;

export type CompactResponse = ReturnType<typeof contextDecoders.compact>;

export function compactSessionApi(sessionId: string): Promise<CompactResponse> {
  return apiDecoded("/compact", contextDecoders.compact, {
    method: "POST",
    body: JSON.stringify({ session_id: sessionId }),
    timeout: COMPACT_TIMEOUT_MS
  });
}

export async function fetchBinary(path: string): Promise<Blob> {
  const response = await daemonClient().fetchBinary(path);
  if (!response.ok) {
    let data: unknown = null;
    if (JSON_CONTENT_TYPE.test(response.contentType) && response.text !== "") {
      try {
        data = decodeJsonText(response.text);
      } catch {
        data = null;
      }
    }
    throw new ApiError({ status: response.status, data, text: response.text });
  }
  return new Blob(response.data ? [response.data] : [], {
    type: response.contentType || "application/octet-stream"
  });
}
