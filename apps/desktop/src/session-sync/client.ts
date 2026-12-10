import { daemonClient } from "@/api/daemon";
import { moduleState } from "@/lib/data/moduleState";
import { after, type Cancel } from "@/lib/dom/schedule";
import { serviceLifecycle, type ServiceLifecycle } from "@/lib/desktop/serviceLifecycle";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  applySessionDocumentEvent,
  applySessionDocumentEvents,
  canRetainSessionDocument
} from "@/session-sync/document";
import { type SessionDocumentContent } from "@/session-sync/documentTypes";
import {
  SessionSyncRegistry,
  type SessionSync,
  type SessionSyncLease
} from "@/session-sync/registry";
import { SessionSyncRuntime } from "@/session-sync/runtime";
import {
  type SessionSyncRuntimeTransition,
  type SessionSyncTimerAdapter,
  type SessionSyncTransportAdapter
} from "@/session-sync/runtimeTypes";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { type SessionDocument, type SessionSyncState } from "@/session-sync/stateMachineTypes";
import {
  createDesktopSessionSyncTransport,
  type DesktopSessionSyncConnection,
  type DesktopSessionSyncEventsBridge
} from "@/session-sync/transport";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";

export type RendererSessionSync = SessionSync<SessionDocumentContent, FramedChatProjectionEvent>;
export type RendererSessionSyncLease = SessionSyncLease<
  SessionDocumentContent,
  FramedChatProjectionEvent
>;

interface SessionSyncClient {
  readonly acquire: (options: {
    readonly sessionId: string;
    readonly preview?: SessionDocument<SessionDocumentContent>;
  }) => RendererSessionSyncLease;
  readonly get: (options: { readonly sessionId: string }) => RendererSessionSync | undefined;
  readonly hasRetained: (options: { readonly sessionId: string }) => boolean;
  readonly size: () => number;
  readonly refresh: (options: { readonly sessionId: string }) => boolean;
  readonly retry: (options: { readonly sessionId: string }) => void;
  readonly dispose: () => void;
}

interface SessionSyncClientOptions<Connection, TimerHandle> {
  readonly transport: SessionSyncTransportAdapter<
    SessionDocumentContent,
    FramedChatProjectionEvent,
    Connection
  >;
  readonly timers: SessionSyncTimerAdapter<TimerHandle>;
  readonly watchdogMs?: number;
  readonly lifecycle?: ServiceLifecycle;
  readonly now?: () => number;
  readonly onError?: (error: Error) => void;
  readonly onTransition?: (
    transition: SessionSyncRuntimeTransition<SessionDocumentContent, FramedChatProjectionEvent>
  ) => void;
}

function createSessionSyncClient<Connection, TimerHandle>({
  transport,
  timers,
  watchdogMs = 15_000,
  lifecycle,
  now,
  onError,
  onTransition
}: SessionSyncClientOptions<Connection, TimerHandle>): SessionSyncClient {
  const runtime = new SessionSyncRuntime({
    transport,
    timers,
    watchdogMs,
    lifecycle,
    now,
    onError,
    onTransition
  });
  const registry = new SessionSyncRegistry({
    reducer: createSessionSyncReducer({
      applyEvent: applySessionDocumentEvent,
      applyEvents: applySessionDocumentEvents
    }),
    execute: runtime.execute,
    canRetain: canRetainSessionDocument,
    onError
  });
  const temporaryRetryReleases = new Set<() => void>();
  return {
    acquire: (options) => registry.acquire({ ...options, initialMode: "incremental" }),
    get: (options) => registry.get(options),
    hasRetained: ({ sessionId }) => registry.hasRetained(sessionId),
    size: () => registry.size,
    refresh: ({ sessionId }) => {
      const sync = registry.get({ sessionId });
      if (sync === undefined) return false;
      sync.dispatch({ type: "refresh_requested", sessionId });
      return true;
    },
    retry: ({ sessionId }) => {
      runtime.resetRecovery({ sessionId });
      const sync = registry.get({ sessionId });
      if (sync !== undefined) {
        sync.dispatch({ type: "refresh_requested", sessionId });
        return;
      }

      const lease = registry.acquire({ sessionId, initialMode: "cold" });
      retainTemporaryRetry({ lease, releases: temporaryRetryReleases });
    },
    dispose: () => {
      for (const release of [...temporaryRetryReleases]) release();
      runtime.dispose();
    }
  };
}

const singleton = moduleState(
  (): { client?: SessionSyncClient } => ({}),
  (held) => held.client?.dispose()
);

export function acquireSessionSync(options: {
  readonly sessionId: string;
  readonly preview?: SessionDocument<SessionDocumentContent>;
}): RendererSessionSyncLease {
  return getSessionSyncClient().acquire(options);
}

export function getSessionSync({
  sessionId
}: {
  sessionId: string;
}): RendererSessionSync | undefined {
  return getSessionSyncClient().get({ sessionId });
}

export function hasRetainedSessionSync({ sessionId }: { readonly sessionId: string }): boolean {
  return singleton().client?.hasRetained({ sessionId }) ?? false;
}

export function activeSessionSyncCount(): number {
  return singleton().client?.size() ?? 0;
}

export function refreshSessionSync({ sessionId }: { readonly sessionId: string }): boolean {
  return singleton().client?.refresh({ sessionId }) ?? false;
}

export function refreshSessionSyncIfDisconnected({
  sessionId
}: {
  readonly sessionId: string;
}): boolean {
  const phase = singleton().client?.get({ sessionId })?.getSnapshot().phase;
  if (phase === "failed" || phase === "closed") return refreshSessionSync({ sessionId });
  return false;
}

export function retrySessionSync({ sessionId }: { readonly sessionId: string }): void {
  getSessionSyncClient().retry({ sessionId });
}

export function waitForAuthoritativeSessionSync({
  sync,
  signal
}: {
  readonly signal?: AbortSignal;
  readonly sync: RendererSessionSync;
}): Promise<SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const current = sync.getSnapshot();
  if (hasCurrentAuthoritativeSnapshot(current)) return Promise.resolve(current);
  const failure = syncWaitFailure(current);
  if (failure !== undefined) return Promise.reject(failure);

  return new Promise((resolve, reject) => {
    const unsubscribe = sync.subscribe(() => {
      const state = sync.getSnapshot();
      if (hasCurrentAuthoritativeSnapshot(state)) {
        cleanup();
        resolve(state);
        return;
      }
      const nextFailure = syncWaitFailure(state);
      if (nextFailure === undefined) return;
      cleanup();
      reject(nextFailure);
    });
    const abort = () => {
      cleanup();
      reject(signal?.reason);
    };
    const cleanup = () => {
      unsubscribe();
      signal?.removeEventListener("abort", abort);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function getSessionSyncClient(): SessionSyncClient {
  const held = singleton();
  held.client ??= createDefaultSessionSyncClient();
  return held.client;
}

function retainTemporaryRetry({
  lease,
  releases
}: {
  readonly lease: RendererSessionSyncLease;
  readonly releases: Set<() => void>;
}): void {
  let unsubscribe = (): void => {};
  let releaseScheduled = false;
  const release = (): void => {
    if (!releases.delete(release)) return;
    unsubscribe();
    lease.release();
  };
  const releaseIfSettled = (): void => {
    if (!isRetrySettled(lease.sync.getSnapshot()) || releaseScheduled) return;
    releaseScheduled = true;
    queueMicrotask(() => {
      releaseScheduled = false;
      if (!isRetrySettled(lease.sync.getSnapshot())) return;
      release();
    });
  };

  releases.add(release);
  unsubscribe = lease.sync.subscribe(releaseIfSettled);
  releaseIfSettled();
}

function isRetrySettled(
  state: SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>
): boolean {
  return state.phase === "live" || state.phase === "failed" || state.phase === "closed";
}

function createDefaultSessionSyncClient(): SessionSyncClient {
  const onError = (error: Error): void => {
    console.error("[arden] Session sync error", error);
  };
  const client = createSessionSyncClient<DesktopSessionSyncConnection, Cancel>({
    transport: createDesktopSessionSyncTransport({
      events: lateBoundDesktopEventsBridge,
      onError
    }),
    timers: {
      schedule: ({ delayMs, onFire }) => after(delayMs, onFire),
      cancel: ({ timer }) => timer()
    },
    watchdogMs: 15_000,
    lifecycle: serviceLifecycle,
    onError,
    onTransition: (transition) => {
      if (transition.current.phase === "failed" && transition.previous.phase !== "failed") {
        console.error("[arden] Session sync failed", {
          sessionId: transition.sessionId,
          generation: transition.generation,
          reason: transition.current.failure.reason,
          message: transition.current.failure.message
        });
      }
      materializeSessionSyncTransition(transition);
    }
  });
  window.addEventListener("beforeunload", client.dispose, { once: true });
  return client;
}

const lateBoundDesktopEventsBridge = {
  connectSession: (sessionId, requestId, afterSeq) =>
    daemonClient().events.connectSession(sessionId, requestId, afterSeq),
  disconnect: (connectionId) => daemonClient().events.disconnect(connectionId),
  onData: (callback) => daemonClient().events.onData(callback)
} satisfies DesktopSessionSyncEventsBridge;

function hasCurrentAuthoritativeSnapshot(
  state: SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>
): boolean {
  return (
    (state.phase === "catching_up" || state.phase === "live") &&
    state.projection.kind === "authoritative"
  );
}

function syncWaitFailure(
  state: SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>
): Error | undefined {
  if (state.phase === "failed") {
    return new Error(`Session sync failed before history navigation: ${state.failure.message}`);
  }
  if (state.phase === "closed") {
    return new Error("Session sync closed before history navigation");
  }
  return undefined;
}
