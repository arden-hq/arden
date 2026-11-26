import type { ValueTable } from "@/lib/valueTable";
import { SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE } from "@/session-sync/runtimeTypes";
import {
  type DesktopStreamFailure,
  DESKTOP_STREAM_FAILURE_KIND
} from "@/lib/desktop/serviceLifecycle";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import {
  decodeSessionSyncProtocolFrame,
  SESSION_SYNC_PROTOCOL_RESULT_KIND
} from "@/session-sync/protocol";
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
import type { SessionSyncTransportFailure } from "@/session-sync/stateMachineTypes";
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
  readonly connectSession: (sessionId: string, requestId?: string) => Promise<string>;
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

const CONNECTION_STATE_KIND: ValueTable<ConnectionState["kind"]> = {
  closed: "closed",
  connecting: "connecting",
  connected: "connected"
};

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
  const isClosed = (): boolean => state.kind === CONNECTION_STATE_KIND.closed;

  const close = (): Promise<void> => {
    if (state.kind === CONNECTION_STATE_KIND.closed) return closing ?? Promise.resolve();
    const connectionId =
      state.kind === CONNECTION_STATE_KIND.connected ? state.connectionId : undefined;
    state = { kind: "closed" };
    removeListener();
    if (connectionId !== undefined) closing = disconnect(connectionId);
    else if (connecting !== undefined) closing = disconnectWhenKnown(connecting);
    else closing = Promise.resolve();
    return closing;
  };
  const connection = { close } satisfies DesktopSessionSyncConnection;
  const terminate = (failure: SessionSyncTransportFailure): void => {
    if (state.kind === CONNECTION_STATE_KIND.closed) return;
    if (attemptId !== undefined)
      markChatOpen({ sessionId: options.sessionId, phase: "stream_failed", attemptId });
    void close();
    options.onFrame({ type: "closed", failure });
  };
  const applyPayload = (payload: DesktopSessionSyncPayload): void =>
    measurePhase("sync:payload", () => applyPayloadNow(payload));
  const applyPayloadNow = (payload: DesktopSessionSyncPayload): void => {
    if (
      state.kind !== CONNECTION_STATE_KIND.connected ||
      payload.connectionId !== state.connectionId
    )
      return;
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
    for (const raw of payload.events ?? []) {
      let decoded: ReturnType<typeof decodeSessionSyncProtocolFrame>;
      try {
        decoded = decodeSessionSyncProtocolFrame({ sessionId: options.sessionId, raw });
      } catch (cause) {
        const error = toError(cause);
        onError(error);
        if (attemptId !== undefined)
          markChatOpen({ sessionId: options.sessionId, phase: "stream_failed", attemptId });
        void close();
        options.onFrame({ type: "protocol_error", message: error.message });
        return;
      }
      try {
        const frame =
          decoded.kind === SESSION_SYNC_PROTOCOL_RESULT_KIND.frame
            ? decoded.frame
            : ({ type: "activity" } as const);
        if (
          frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.snapshot &&
          attemptId !== undefined
        )
          markChatOpen({ sessionId: options.sessionId, phase: "snapshot_received", attemptId });
        measurePhase("sync:frame", () => options.onFrame(frame));
      } catch (cause) {
        const error = toError(cause);
        onError(error);
        queueMicrotask(() => {
          throw error;
        });
      }
      if (isClosed()) return;
    }
    if (payload.failure !== undefined) {
      if (attemptId !== undefined)
        markChatOpen({ sessionId: options.sessionId, phase: "stream_failed", attemptId });
      const failure = payload.failure;
      onError(new Error(failure.message));
      switch (failure.kind) {
        case DESKTOP_STREAM_FAILURE_KIND.protocol:
          void close();
          options.onFrame({ type: "protocol_error", message: failure.message });
          return;
        case DESKTOP_STREAM_FAILURE_KIND.http:
          if (!failure.retryable) {
            void close();
            options.onFrame({
              type: "fatal",
              failure: { reason: "http", status: failure.status, message: failure.message }
            });
            return;
          }
          break;
        case DESKTOP_STREAM_FAILURE_KIND.transport:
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
    if (state.kind === CONNECTION_STATE_KIND.closed) return;
    if (attemptId !== undefined)
      markChatOpen({
        sessionId: options.sessionId,
        phase: "stream_attempt",
        attemptId,
        requestId
      });
    try {
      removeListener = events.onData((payload) => {
        if (state.kind === CONNECTION_STATE_KIND.closed) return;
        if (state.kind === CONNECTION_STATE_KIND.connecting) {
          state = { ...state, buffered: [...state.buffered, payload] };
          return;
        }
        applyPayload(payload);
      });
      connecting = events.connectSession(options.sessionId, requestId);
    } catch (cause) {
      const error = toError(cause);
      onError(error);
      terminate(transportFailure("error", error.message));
      return;
    }
    void connecting.then(
      (connectionId) => {
        if (typeof connectionId !== "string" || connectionId.length === 0) {
          if (state.kind !== CONNECTION_STATE_KIND.closed) {
            const error = new Error("Session resume returned no connection ID");
            onError(error);
            terminate(transportFailure("error", error.message));
          }
          return;
        }
        if (state.kind === CONNECTION_STATE_KIND.closed) return;
        if (state.kind !== CONNECTION_STATE_KIND.connecting) return;
        const buffered = state.buffered;
        state = { kind: "connected", connectionId };
        for (const payload of buffered) {
          applyPayload(payload);
          if (isClosed()) return;
        }
      },
      (cause) => {
        if (state.kind === CONNECTION_STATE_KIND.closed) return;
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
