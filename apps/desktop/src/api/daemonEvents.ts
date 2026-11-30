import {
  DAEMON_STREAM_FETCH_INIT,
  daemonHeaders,
  daemonUrl,
  type DaemonAccess,
  type DaemonFetch
} from "@/api/daemonAccess";
import { retryableStatus } from "@arden-hq/std/retry";
import { createServerEventParser, ServerStreamFailureError } from "@/api/serverEventParser";
import type { DesktopStreamFailure } from "@/lib/desktop/serviceLifecycle";
import { userErrorText } from "@/lib/format/userErrorText";
import { after, type Cancel } from "@/lib/dom/schedule";
import {
  CHAT_OPEN_SERVER_TIMINGS,
  CHAT_OPEN_TIMING_REQUEST_HEADER,
  CHAT_OPEN_TIMING_RESPONSE_HEADER,
  type ChatOpenServerTiming
} from "@arden-hq/protocol/chat-open-timing";

interface DaemonStreamPayload {
  readonly connectionId: string;
  readonly connected?: boolean;
  readonly requestId?: string;
  readonly serverTimingsMs?: Readonly<Partial<Record<ChatOpenServerTiming, number>>>;
  readonly events?: ReadonlyArray<unknown>;
  readonly failure?: DesktopStreamFailure;
  readonly closed?: boolean;
  readonly reason?: string;
}

export interface DaemonEvents {
  readonly connectSession: (
    sessionId: string,
    requestId?: string,
    afterSeq?: number
  ) => Promise<string>;
  readonly connectAutomation: (afterSeq?: number) => Promise<string>;
  readonly disconnect: (connectionId: string) => Promise<void>;
  readonly onData: (callback: (payload: DaemonStreamPayload) => void) => () => void;
}

function readChatOpenServerTimings(
  value: string | null
): Readonly<Partial<Record<ChatOpenServerTiming, number>>> | undefined {
  if (value === null || value.length > 512) return undefined;
  const timings: Partial<Record<ChatOpenServerTiming, number>> = {};
  for (const metric of value.split(",")) {
    const match = /^arden_chat_open_([a-z_]+);dur=(\d+(?:\.\d+)?)$/.exec(metric.trim());
    if (!match) continue;
    const name = CHAT_OPEN_SERVER_TIMINGS.find((candidate) => candidate === match[1]);
    if (name === undefined || timings[name] !== undefined) continue;
    const durationMs = Number(match[2]);
    if (Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= 120_000)
      timings[name] = durationMs;
  }
  return Object.keys(timings).length === 0 ? undefined : timings;
}

const MAX_SESSION_EVENT_STREAMS = 4;
const EVENT_BATCH_WINDOW_MS = 16;

type StreamPartition = "session" | "automation";

function streamHttpFailure(status: number): DesktopStreamFailure {
  return {
    kind: "http",
    status,
    retryable: retryableStatus(status),
    message: `Event stream returned HTTP ${status}`
  };
}

export function createDaemonEvents({
  access,
  fetch,
  batchWindowMs = EVENT_BATCH_WINDOW_MS
}: {
  access: () => Promise<DaemonAccess>;
  fetch: DaemonFetch;
  batchWindowMs?: number;
}): DaemonEvents {
  const listeners = new Set<(payload: DaemonStreamPayload) => void>();
  const streams = new Map<
    string,
    { readonly controller: AbortController; readonly partition: StreamPartition }
  >();

  const deliver = (payload: DaemonStreamPayload): void => {
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  };

  const run = async (
    connectionId: string,
    path: string,
    signal: AbortSignal,
    requestId?: string
  ): Promise<DaemonStreamPayload> => {
    const batch = createEventBatch({
      windowMs: batchWindowMs,
      send: (events) => {
        if (!signal.aborted) deliver({ connectionId, events });
      }
    });
    try {
      const current = await access();
      if (current.status === "unavailable")
        return { connectionId, failure: streamHttpFailure(503) };
      let response: Response;
      try {
        response = await fetch(daemonUrl(current.serverUrl, path), {
          headers: {
            ...daemonHeaders(current.capability),
            ...(requestId === undefined
              ? {}
              : {
                  "x-request-id": requestId,
                  [CHAT_OPEN_TIMING_REQUEST_HEADER]: "1"
                })
          },
          ...DAEMON_STREAM_FETCH_INIT,
          signal
        });
      } catch (cause) {
        return { connectionId, failure: transportFailure(cause) };
      }
      if (!response.ok || response.body === null) {
        return { connectionId, failure: streamHttpFailure(response.status) };
      }
      if (!signal.aborted) {
        const requestId = response.headers.get("x-request-id");
        const serverTimingsMs = readChatOpenServerTimings(
          response.headers.get(CHAT_OPEN_TIMING_RESPONSE_HEADER)
        );
        deliver({
          connectionId,
          connected: true,
          ...(requestId === null ? {} : { requestId }),
          ...(serverTimingsMs === undefined ? {} : { serverTimingsMs })
        });
      }
      const parser = createServerEventParser({
        onUnknownEvent: (frame) => console.warn("[arden] dropped unknown server event:", frame.type)
      });
      const reader = response.body.getReader();
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch (cause) {
          return { connectionId, failure: transportFailure(cause) };
        }
        try {
          for (const event of chunk.done ? parser.end() : parser.push(chunk.value))
            batch.push(event);
        } catch (cause) {
          if (cause instanceof ServerStreamFailureError) {
            return { connectionId, failure: transportFailure(cause) };
          }
          return { connectionId, failure: { kind: "protocol", message: messageOf(cause) } };
        }
        if (chunk.done) return { connectionId, closed: true, reason: "eof" };
      }
    } finally {
      batch.flush();
    }
  };

  const connect = (
    partition: StreamPartition,
    path: string,
    requestId?: string
  ): Promise<string> => {
    const open = [...streams.values()].filter((stream) => stream.partition === partition).length;
    if (partition === "session" && open >= MAX_SESSION_EVENT_STREAMS) {
      return Promise.reject(
        new Error(`Event stream limit reached for ${partition}: ${MAX_SESSION_EVENT_STREAMS}`)
      );
    }
    const connectionId = crypto.randomUUID();
    const controller = new AbortController();
    streams.set(connectionId, { controller, partition });
    void run(connectionId, path, controller.signal, requestId)
      .catch((cause: unknown) => ({ connectionId, failure: transportFailure(cause) }))
      .then((terminal) => {
        if (streams.delete(connectionId)) deliver(terminal);
        controller.abort();
      });
    return Promise.resolve(connectionId);
  };

  return {
    connectSession: (sessionId, requestId, afterSeq) =>
      connect(
        "session",
        afterSeq !== undefined && Number.isFinite(afterSeq) && afterSeq > 0
          ? `/chat/events/${encodeURIComponent(sessionId)}?after_seq=${afterSeq}`
          : `/chat/events/${encodeURIComponent(sessionId)}`,
        requestId
      ),
    connectAutomation: (afterSeq) =>
      connect(
        "automation",
        afterSeq !== undefined && Number.isFinite(afterSeq)
          ? `/automations/events?after_seq=${afterSeq}`
          : "/automations/events"
      ),
    disconnect: (connectionId) => {
      const stream = streams.get(connectionId);
      streams.delete(connectionId);
      stream?.controller.abort();
      return Promise.resolve();
    },
    onData: (callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }
  };
}

function createEventBatch({
  windowMs,
  send,
  now = () => performance.now()
}: {
  windowMs: number;
  send: (events: ReadonlyArray<unknown>) => void;
  now?: () => number;
}): { readonly push: (event: unknown) => void; readonly flush: () => void } {
  let pending: unknown[] = [];
  let cancelFlush: Cancel | undefined;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  const flush = (): void => {
    cancelFlush?.();
    cancelFlush = undefined;
    if (pending.length === 0) return;
    const events = pending;
    pending = [];
    lastSentAt = now();
    send(events);
  };
  return {
    push: (event) => {
      pending.push(event);
      if (cancelFlush !== undefined) return;
      cancelFlush = after(Math.max(0, windowMs - (now() - lastSentAt)), flush);
    },
    flush
  };
}

function transportFailure(cause: unknown): DesktopStreamFailure {
  return { kind: "transport", message: messageOf(cause) };
}

function messageOf(cause: unknown): string {
  return userErrorText(cause);
}
