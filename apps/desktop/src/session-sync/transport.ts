import { type DesktopStreamFailure } from "@/lib/desktop/serviceLifecycle";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { decodeSessionSyncProtocolFrame } from "@/session-sync/protocol";
import { measurePhase } from "@/lib/dom/mainThreadPerformance";
import {
  beginChatOpenAttempt,
  chatOpenRecordingEpoch,
  markChatOpen
} from "@/lib/dom/chatOpenPerformance";
import type { ChatOpenServerTiming } from "@arden-hq/protocol/chat-open-timing";
import type {
  SessionSyncTransportAdapter,
  SessionSyncTransportOpenOptions
} from "@/session-sync/runtimeTypes";
import type {
  SessionStreamEvent,
  SessionSyncTransportFailure
} from "@/session-sync/stateMachineTypes";
import { toError } from "@arden-hq/std/errors";

interface DesktopSessionSyncPayload {
  readonly connectionId: string;
  readonly connected?: boolean;
  readonly requestId?: string;
  readonly serverTimingsMs?: Readonly<Partial<Record<ChatOpenServerTiming, number>>>;
  readonly events?: ReadonlyArray<unknown>;
  readonly failure?: DesktopStreamFailure;
  readonly closed?: boolean;
  readonly reason?: string;
}

export interface DesktopSessionSyncEventsBridge {
  readonly connectSession: (
    sessionId: string,
    requestId?: string,
    afterSeq?: number
  ) => Promise<string>;
  readonly disconnect: (connectionId: string) => Promise<void>;
  readonly onData: (callback: (payload: DesktopSessionSyncPayload) => void) => () => void;
}

export interface DesktopSessionSyncConnection {
  readonly close: () => Promise<void>;
}

export interface DesktopSessionSyncTransportOptions {
  readonly events: DesktopSessionSyncEventsBridge;
  readonly onError?: (error: Error) => void;
}

type ConnectionState =
  | {
      readonly kind: "connecting";
      readonly buffered: ReadonlyArray<DesktopSessionSyncPayload>;
    }
  | { readonly kind: "connected"; readonly connectionId: string }
  | { readonly kind: "closed" };

export function createDesktopSessionSyncTransport({
  events,
  onError = () => {}
}: DesktopSessionSyncTransportOptions): SessionSyncTransportAdapter<
  SessionDocumentContent,
  FramedChatProjectionEvent,
  DesktopSessionSyncConnection
> {
  let unsentDisconnects: Promise<void> | undefined;
  const disconnect = (connectionId: string): Promise<void> => {
    try {
      return events.disconnect(connectionId).catch((cause) => onError(toError(cause)));
    } catch (cause) {
      onError(toError(cause));
      return Promise.resolve();
    }
  };
  const disconnectWhenKnown = (connecting: Promise<string>): Promise<void> => {
    const sent = connecting.then(
      (connectionId) => ({
        reply: connectionId.length > 0 ? disconnect(connectionId) : Promise.resolve()
      }),
      () => ({ reply: Promise.resolve() })
    );
    const previous = unsentDisconnects;
    const current = Promise.all([previous, sent]).then(() => {});
    unsentDisconnects = current;
    void current.then(() => {
      if (unsentDisconnects === current) unsentDisconnects = undefined;
    });
    return sent.then(({ reply }) => reply);
  };

  return {
    open: (options) =>
      openDesktopSessionSyncConnection({
        events,
        onError,
        options,
        unsentDisconnects,
        disconnect,
        disconnectWhenKnown
      }),
    close: ({ connection }) => connection.close()
  };
}

function openDesktopSessionSyncConnection({
  events,
  onError,
  options,
  unsentDisconnects,
  disconnect,
  disconnectWhenKnown
}: {
  events: DesktopSessionSyncEventsBridge;
  onError: (error: Error) => void;
  options: SessionSyncTransportOpenOptions<SessionDocumentContent, FramedChatProjectionEvent>;
  unsentDisconnects: Promise<void> | undefined;
  disconnect: (connectionId: string) => Promise<void>;
  disconnectWhenKnown: (connecting: Promise<string>) => Promise<void>;
}): Promise<DesktopSessionSyncConnection> {
  let state: ConnectionState = { kind: "connecting", buffered: [] };
  let removeListener = (): void => {};
  let connecting: Promise<string> | undefined;
  let closing: Promise<void> | undefined;
  const attemptId = beginChatOpenAttempt({
    sessionId: options.sessionId,
    generation: options.generation
  });
  const recordingEpoch = chatOpenRecordingEpoch();
  const requestId =
    attemptId !== undefined && recordingEpoch !== undefined ? crypto.randomUUID() : undefined;
  const isClosed = (): boolean => state.kind === "closed";

  const close = (): Promise<void> => {
    if (state.kind === "closed") return closing ?? Promise.resolve();
    const connectionId = state.kind === "connected" ? state.connectionId : undefined;
    state = { kind: "closed" };
    removeListener();
    if (connectionId !== undefined) closing = disconnect(connectionId);
    else if (connecting !== undefined) closing = disconnectWhenKnown(connecting);
    else closing = Promise.resolve();
    return closing;
  };
  const connection = { close } satisfies DesktopSessionSyncConnection;
  const terminate = (failure: SessionSyncTransportFailure): void => {
    if (state.kind === "closed") return;
    if (attemptId !== undefined)
      markChatOpen({ sessionId: options.sessionId, phase: "stream_failed", attemptId });
    void close();
    options.onFrame({ type: "closed", failure });
  };
  const applyPayload = (payload: DesktopSessionSyncPayload): void =>
    measurePhase("sync:payload", () => applyPayloadNow(payload));
  const applyPayloadNow = (payload: DesktopSessionSyncPayload): void => {
    if (state.kind !== "connected" || payload.connectionId !== state.connectionId) return;
    if (payload.connected === true && attemptId !== undefined)
      markChatOpen({
        sessionId: options.sessionId,
        phase: "stream_connected",
        attemptId,
        requestId: payload.requestId
      });
    if (
      payload.connected === true &&
      attemptId !== undefined &&
      payload.serverTimingsMs !== undefined &&
      recordingEpoch !== undefined &&
      recordingEpoch === chatOpenRecordingEpoch()
    )
      markChatOpen({
        sessionId: options.sessionId,
        phase: "server_prepared",
        attemptId,
        requestId: payload.requestId,
        serverTimingsMs: payload.serverTimingsMs,
        durationMs: payload.serverTimingsMs.resume_total
      });
    const dispatchFrame = (frame: Parameters<typeof options.onFrame>[0]): void => {
      try {
        if (frame.type === "snapshot" && attemptId !== undefined)
          markChatOpen({ sessionId: options.sessionId, phase: "snapshot_received", attemptId });
        measurePhase("sync:frame", () => options.onFrame(frame));
      } catch (cause) {
        const error = toError(cause);
        onError(error);
        queueMicrotask(() => {
          throw error;
        });
      }
    };
    const bufferedEvents: SessionStreamEvent<FramedChatProjectionEvent>[] = [];
    const flushBufferedEvents = (): boolean => {
      if (bufferedEvents.length === 0) return !isClosed();
      const first = bufferedEvents[0];
      const frame =
        bufferedEvents.length === 1 && first !== undefined
          ? ({ type: "event", event: first } as const)
          : ({ type: "events", events: bufferedEvents.slice() } as const);
      bufferedEvents.length = 0;
      dispatchFrame(frame);
      return !isClosed();
    };
    for (const raw of payload.events ?? []) {
      let decoded: ReturnType<typeof decodeSessionSyncProtocolFrame>;
      try {
        decoded = decodeSessionSyncProtocolFrame({ sessionId: options.sessionId, raw });
      } catch (cause) {
        if (!flushBufferedEvents()) return;
        const error = toError(cause);
        onError(error);
        if (attemptId !== undefined)
          markChatOpen({ sessionId: options.sessionId, phase: "stream_failed", attemptId });
        void close();
        options.onFrame({ type: "protocol_error", message: error.message });
        return;
      }
      const frame = decoded.kind === "frame" ? decoded.frame : ({ type: "activity" } as const);
      if (frame.type === "event") {
        bufferedEvents.push(frame.event);
        continue;
      }
      if (!flushBufferedEvents()) return;
      dispatchFrame(frame);
      if (isClosed()) return;
    }
    if (!flushBufferedEvents()) return;
    if (payload.failure !== undefined) {
      if (attemptId !== undefined)
        markChatOpen({ sessionId: options.sessionId, phase: "stream_failed", attemptId });
      const failure = payload.failure;
      onError(new Error(failure.message));
      switch (failure.kind) {
        case "protocol":
          void close();
          options.onFrame({ type: "protocol_error", message: failure.message });
          return;
        case "http":
          if (!failure.retryable) {
            void close();
            options.onFrame({
              type: "fatal",
              failure: { reason: "http", status: failure.status, message: failure.message }
            });
            return;
          }
          break;
        case "transport":
          break;
      }
      terminate(transportFailure("error", failure.message));
      return;
    }
    if (payload.closed === true) {
      terminate(
        transportFailure("closed", payload.reason ?? "session transport closed unexpectedly")
      );
    }
  };

  const start = (): void => {
    if (state.kind === "closed") return;
    if (attemptId !== undefined)
      markChatOpen({
        sessionId: options.sessionId,
        phase: "stream_attempt",
        attemptId,
        requestId
      });
    try {
      removeListener = events.onData((payload) => {
        if (state.kind === "closed") return;
        if (state.kind === "connecting") {
          state = { ...state, buffered: [...state.buffered, payload] };
          return;
        }
        applyPayload(payload);
      });
      connecting = events.connectSession(options.sessionId, requestId, options.afterSequence);
    } catch (cause) {
      const error = toError(cause);
      onError(error);
      terminate(transportFailure("error", error.message));
      return;
    }
    void connecting.then(
      (connectionId) => {
        if (typeof connectionId !== "string" || connectionId.length === 0) {
          if (state.kind !== "closed") {
            const error = new Error("Session resume returned no connection ID");
            onError(error);
            terminate(transportFailure("error", error.message));
          }
          return;
        }
        if (state.kind === "closed") return;
        if (state.kind !== "connecting") return;
        const buffered = state.buffered;
        state = { kind: "connected", connectionId };
        for (const payload of buffered) {
          applyPayload(payload);
          if (isClosed()) return;
        }
      },
      (cause) => {
        if (state.kind === "closed") return;
        const error = toError(cause);
        onError(error);
        terminate(transportFailure("error", error.message));
      }
    );
  };

  if (unsentDisconnects === undefined) start();
  else void unsentDisconnects.then(start);

  return Promise.resolve(connection);
}

function transportFailure(
  kind: SessionSyncTransportFailure["kind"],
  message: string
): SessionSyncTransportFailure {
  return { reason: "transport", kind, message };
}
