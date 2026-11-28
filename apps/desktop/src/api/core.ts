import { daemonClient } from "@/api/daemon";
import { healthDecoders, healthRoutes } from "@arden-hq/protocol/health";
import type { chatDecoders } from "@arden-hq/protocol/chat";
import type { daemonDecoders } from "@arden-hq/protocol/daemon";
import type { googleDecoders } from "@arden-hq/protocol/google";
import type { mcpDecoders } from "@arden-hq/protocol/mcp";
import type { mobileDecoders } from "@arden-hq/protocol/mobile";
import type { modelEndpointDecoders } from "@arden-hq/protocol/model-endpoints";
import type { modelDecoders } from "@arden-hq/protocol/models";
import type { permissionDecoders } from "@arden-hq/protocol/permissions";
import type { runDecoders } from "@arden-hq/protocol/runs";
import type { sessionDecoders } from "@arden-hq/protocol/sessions";
import type { terminalDecoders } from "@arden-hq/protocol/sessions/terminals";
import type { spaceDecoders } from "@arden-hq/protocol/spaces";
import type { taskProposalDecoders } from "@arden-hq/protocol/proposals";
import type { toolDecoders } from "@arden-hq/protocol/tools";
import type { wikiDecoders } from "@arden-hq/protocol/wiki";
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

function errorMessageFromResponse(response: {
  status: number;
  data?: unknown;
  text?: string;
}): string {
  if (isRecord(response.data)) {
    if (typeof response.data.detail === "string") return response.data.detail;
    if (typeof response.data.message === "string") return response.data.message;
  }
  return response.text || `HTTP ${response.status}`;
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
  if (!response.contentType.includes("application/json")) {
    throw new Error(`Expected JSON from ${init.method ?? "GET"} ${path}`);
  }
  return decode(response.data);
}

type DecoderOutput<Decoders> = {
  [K in keyof Decoders]: Decoders[K] extends ApiDecoder<infer A> ? A : never;
}[keyof Decoders];

type ProtocolDecoded =
  | DecoderOutput<typeof chatDecoders>
  | DecoderOutput<typeof daemonDecoders>
  | DecoderOutput<typeof googleDecoders>
  | DecoderOutput<typeof healthDecoders>
  | DecoderOutput<typeof mcpDecoders>
  | DecoderOutput<typeof mobileDecoders>
  | DecoderOutput<typeof modelDecoders>
  | DecoderOutput<typeof modelEndpointDecoders>
  | DecoderOutput<typeof permissionDecoders>
  | DecoderOutput<typeof runDecoders>
  | DecoderOutput<typeof sessionDecoders>
  | DecoderOutput<typeof spaceDecoders>
  | DecoderOutput<typeof taskProposalDecoders>
  | DecoderOutput<typeof terminalDecoders>
  | DecoderOutput<typeof toolDecoders>
  | DecoderOutput<typeof wikiDecoders>;

type IsProtocolDecoded<T, D = ProtocolDecoded> = D extends unknown
  ? [T] extends [D]
    ? [D] extends [T]
      ? true
      : never
    : never
  : never;

type WireInit<T> = [IsProtocolDecoded<T>] extends [never]
  ? [init?: ApiRequestInit]
  : [init: ApiRequestInit & { readonly useTheProtocolDecoderWithApiDecoded: never }];

function trustedDaemonJson<T>(value: unknown): T {
  return value as T;
}

export function apiJson<T = unknown>(
  path: string,
  ...[init = {}]: WireInit<T>
): Promise<NoInfer<T>> {
  return apiDecoded(path, trustedDaemonJson<T>, init);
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

export interface CompactResponse {
  status: string;
  message?: string;
  message_count?: number;
  before_messages?: number;
  after_messages?: number;
  messages_compressed?: number;
}

export function compactSessionApi(sessionId: string): Promise<CompactResponse> {
  return apiDecoded("/compact", decodeCompactResponse, {
    method: "POST",
    body: JSON.stringify({ session_id: sessionId }),
    timeout: COMPACT_TIMEOUT_MS
  });
}

export async function fetchBinary(path: string): Promise<Blob> {
  const response = await daemonClient().fetchBinary(path);
  if (!response.ok) {
    throw new ApiError({ status: response.status, data: null, text: response.text });
  }
  return new Blob(response.data ? [response.data] : [], {
    type: response.contentType || "application/octet-stream"
  });
}

function decodeCompactResponse(value: unknown): CompactResponse {
  if (!isRecord(value) || typeof value.status !== "string") {
    throw new Error("Invalid /compact response");
  }
  return {
    status: value.status,
    ...(typeof value.message === "string" ? { message: value.message } : {}),
    ...(typeof value.message_count === "number" ? { message_count: value.message_count } : {}),
    ...(typeof value.before_messages === "number"
      ? { before_messages: value.before_messages }
      : {}),
    ...(typeof value.after_messages === "number" ? { after_messages: value.after_messages } : {}),
    ...(typeof value.messages_compressed === "number"
      ? { messages_compressed: value.messages_compressed }
      : {})
  };
}
