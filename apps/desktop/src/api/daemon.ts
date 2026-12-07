import { SERVER_BOOT_HEADER } from "@arden-hq/protocol/daemon";
import {
  DAEMON_FETCH_INIT,
  createDaemonAccess,
  type DaemonAccess,
  daemonHeaders,
  daemonUrl,
  type DaemonAccessBridge,
  type DaemonFetch
} from "@/api/daemonAccess";
import { decodeJsonText } from "@/lib/data/jsonText";
import { after } from "@/lib/dom/schedule";
import { serviceBridge } from "@/lib/desktop/bridge";
import { noteServerBoot } from "@/lib/data/serverBoot";
import { admitWrite } from "@/lib/desktop/writeAdmission";
import { createDaemonEvents, type DaemonEvents } from "@/api/daemonEvents";

interface DaemonRequest {
  readonly path: string;
  readonly method?: string | undefined;
  readonly body?: string | undefined;
  readonly timeout?: number | undefined;
}

interface DaemonResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly contentType: string;
  readonly data: unknown;
  readonly text: string;
}

interface DaemonBinaryResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly contentType: string;
  readonly data: ArrayBuffer | null;
  readonly text: string;
}

export interface DaemonClient {
  readonly request: (request: DaemonRequest, signal?: AbortSignal) => Promise<DaemonResponse>;
  readonly fetchBinary: (path: string) => Promise<DaemonBinaryResponse>;
  readonly events: DaemonEvents;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const BINARY_TIMEOUT_MS = 60_000;
const RESTARTING = "Arden is restarting. Try again in a moment.";
const WRITE_ADMISSIONS = 3;

type DaemonAdmission = (signal?: AbortSignal) => Promise<void>;

const NON_INVALIDATING_STREAM_EVENTS = new Set([
  "stream_keepalive",
  "stream_live",
  "session_run_activity",
  "TEXT_MESSAGE_CONTENT",
  "REASONING_MESSAGE_CONTENT",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_OUTPUT_DELTA"
]);

function shouldInvalidateReads(events: ReadonlyArray<unknown> | undefined): boolean {
  if (events === undefined || events.length === 0) return false;
  return events.some((event) => {
    if (typeof event !== "object" || event === null || !("type" in event)) return true;
    return typeof event.type !== "string" || !NON_INVALIDATING_STREAM_EVENTS.has(event.type);
  });
}

function createDaemonClient({
  bridge,
  fetch = (url, init) => globalThis.fetch(url, init),
  onServerBoot,
  admit
}: {
  bridge: DaemonAccessBridge;
  fetch?: DaemonFetch;
  admit?: DaemonAdmission | undefined;
  onServerBoot: (bootId: string) => void;
}): DaemonClient {
  const access = createDaemonAccess(bridge);
  const answered: DaemonFetch = async (url, init) => {
    const response = await fetch(url, init);
    const bootId = response.headers.get(SERVER_BOOT_HEADER);
    if (bootId !== null) onServerBoot(bootId);
    return response;
  };

  const admitted = async (method: string, signal?: AbortSignal): Promise<DaemonAccess> => {
    if (admit === undefined || isRead(method)) return access();
    let current: DaemonAccess = { status: "unavailable", message: RESTARTING };
    for (let attempt = 0; attempt < WRITE_ADMISSIONS; attempt++) {
      await admit(signal);
      current = await access();
      if (current.status === "ready") return current;
    }
    return current;
  };

  const events = createDaemonEvents({ access, fetch: answered });

  const readsInFlight = new Map<string, Promise<DaemonResponse>>();
  events.onData((payload) => {
    if (
      payload.closed === true ||
      payload.failure !== undefined ||
      shouldInvalidateReads(payload.events)
    ) {
      readsInFlight.clear();
      return;
    }
    if (payload.events !== undefined && payload.events.length > 0) {
      for (const key of readsInFlight.keys()) {
        if (key.includes("/history")) readsInFlight.delete(key);
      }
    }
  });

  const request = (daemonRequest: DaemonRequest, signal?: AbortSignal): Promise<DaemonResponse> => {
    const method = daemonRequest.method ?? "GET";
    if (!isRead(method)) {
      readsInFlight.clear();
      return send(daemonRequest, signal);
    }
    if (signal !== undefined || daemonRequest.body !== undefined)
      return send(daemonRequest, signal);
    const key = `${method.toUpperCase()} ${daemonRequest.path}`;
    const shared = readsInFlight.get(key);
    if (shared) return shared;
    const read = send(daemonRequest);
    readsInFlight.set(key, read);
    const settle = () => {
      if (readsInFlight.get(key) === read) readsInFlight.delete(key);
    };
    read.then(settle, settle);
    return read;
  };

  const send = async (
    { path, method = "GET", body, timeout = DEFAULT_TIMEOUT_MS }: DaemonRequest,
    signal?: AbortSignal
  ): Promise<DaemonResponse> => {
    signal?.throwIfAborted();
    const current = await admitted(method, signal);
    if (current.status === "unavailable") return unavailable(current.message);
    const url = daemonUrl(current.serverUrl, path);
    return withDeadline(
      { method, path, timeout, signal, restarting: unavailable(RESTARTING) },
      async (deadline) => {
        const response = await answered(url, {
          method,
          headers: daemonHeaders(current.capability, body),
          ...(body === undefined ? {} : { body }),
          ...DAEMON_FETCH_INIT,
          signal: deadline
        });
        const contentType = response.headers.get("content-type") ?? "";
        const text = await response.text();
        return {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          contentType,
          data: parseJsonBody(contentType, text),
          text: response.ok ? "" : text
        };
      }
    );
  };

  const fetchBinary = async (path: string): Promise<DaemonBinaryResponse> => {
    const current = await access();
    if (current.status === "unavailable") return unavailable(current.message);
    const url = daemonUrl(current.serverUrl, path);
    return withDeadline(
      { method: "GET", path, timeout: BINARY_TIMEOUT_MS, restarting: unavailable(RESTARTING) },
      async (deadline) => {
        const response = await answered(url, {
          headers: daemonHeaders(current.capability),
          ...DAEMON_FETCH_INIT,
          signal: deadline
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (!response.ok) {
          return {
            ok: false,
            status: response.status,
            statusText: response.statusText,
            contentType,
            data: null,
            text: await response.text()
          };
        }
        return {
          ok: true,
          status: response.status,
          statusText: response.statusText,
          contentType,
          data: await response.arrayBuffer(),
          text: ""
        };
      }
    );
  };

  return { request, fetchBinary, events };
}

async function withDeadline<T>(
  {
    method,
    path,
    timeout,
    signal,
    restarting
  }: {
    method: string;
    path: string;
    timeout: number;
    signal?: AbortSignal | undefined;
    restarting: T;
  },
  run: (deadline: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const cancelTimeout =
    timeout > 0
      ? after(timeout, () => controller.abort(new Error(`Request timed out for ${method} ${path}`)))
      : undefined;
  const abort = (): void =>
    controller.abort(signal?.reason ?? new DOMException("Aborted", "AbortError"));
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try {
    return await run(controller.signal);
  } catch {
    if (controller.signal.aborted) throw controller.signal.reason;
    return restarting;
  } finally {
    signal?.removeEventListener("abort", abort);
    cancelTimeout?.();
  }
}

const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

function isRead(method: string): boolean {
  return READ_METHODS.has(method.toUpperCase());
}

function unavailable(message: string): DaemonBinaryResponse {
  return {
    ok: false,
    status: 503,
    statusText: "Service Unavailable",
    contentType: "text/plain",
    data: null,
    text: message
  };
}

const JSON_CONTENT_TYPE = /\bapplication\/(?:[\w.+-]+\+)?json\b/i;

function parseJsonBody(contentType: string, text: string): unknown {
  if (!JSON_CONTENT_TYPE.test(contentType) || text === "") return null;
  try {
    return decodeJsonText(text);
  } catch {
    return null;
  }
}

let client: DaemonClient | undefined;

export function daemonClient(): DaemonClient {
  client ??= createDaemonClient({
    bridge: {
      access: () => serviceBridge().access(),
      onState: (listener) => serviceBridge().onState(listener)
    },
    onServerBoot: noteServerBoot,
    admit: (signal) => admitWrite({ signal })
  });
  return client;
}
