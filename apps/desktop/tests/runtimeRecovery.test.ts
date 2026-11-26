import { describe, expect, test } from "bun:test";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";
import type { ServiceLifecycle, ServiceLifecycleState } from "@/lib/desktop/serviceLifecycle";
import { SessionSyncRegistry } from "@/session-sync/registry";
import { SessionSyncRuntime } from "@/session-sync/runtime";
import type {
  SessionSyncTransportFrame,
  SessionSyncTransportOpenOptions
} from "@/session-sync/runtimeTypes";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import {
  SESSION_SYNC_FAILURE_REASON,
  SESSION_SYNC_STATE_PHASE,
  type SessionProjectionResult
} from "@/session-sync/stateMachineTypes";

interface FakeTimer {
  readonly id: number;
  readonly delayMs: number;
  readonly fireAt: number;
  readonly onFire: () => void;
  cancelled: boolean;
}

interface OpenedConnection {
  readonly sessionId: string;
  readonly generation: number;
  readonly emit: (frame: SessionSyncTransportFrame<string, string>) => void;
  closed: boolean;
}

function serviceState(
  status: ServiceLifecycleState["status"],
  revision = 1
): ServiceLifecycleState {
  return {
    status,
    revision,
    suspended: false,
    reason: null,
    detail: null,
    restartAttempt: 0,
    migration: null
  };
}

function createFakeLifecycle(initial: ServiceLifecycleState): {
  readonly lifecycle: ServiceLifecycle;
  set: (status: ServiceLifecycleState["status"]) => void;
} {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    lifecycle: {
      getSnapshot: () => state,
      getError: () => undefined,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    },
    set: (status) => {
      state = serviceState(status, state.revision + 1);
      for (const listener of [...listeners]) listener();
    }
  };
}

function createHarness(options?: {
  readonly applyEvent?: (content: string, event: string) => SessionProjectionResult<string>;
  readonly overflowStrategy?: "cold_resume" | "fail";
  readonly maxOverflowRestarts?: number;
  readonly onTransition?: (phase: string) => void;
  readonly initialService?: ServiceLifecycleState;
}) {
  let nowMs = 0;
  let nextTimerId = 1;
  const timers: FakeTimer[] = [];
  const connections: OpenedConnection[] = [];
  const lifecycleCtl = createFakeLifecycle(
    options?.initialService ?? serviceState(SERVICE_STATUS.ready, 1)
  );

  const runtime = new SessionSyncRuntime<string, string, OpenedConnection, FakeTimer>({
    transport: {
      open: async (openOptions: SessionSyncTransportOpenOptions<string, string>) => {
        const connection: OpenedConnection = {
          sessionId: openOptions.sessionId,
          generation: openOptions.generation,
          emit: openOptions.onFrame,
          closed: false
        };
        connections.push(connection);
        return connection;
      },
      close: ({ connection }) => {
        connection.closed = true;
      }
    },
    timers: {
      schedule: ({ delayMs, onFire }) => {
        const timer: FakeTimer = {
          id: nextTimerId++,
          delayMs,
          fireAt: nowMs + delayMs,
          onFire,
          cancelled: false
        };
        timers.push(timer);
        return timer;
      },
      cancel: ({ timer }) => {
        timer.cancelled = true;
      }
    },
    watchdogMs: 15_000,
    lifecycle: lifecycleCtl.lifecycle,
    now: () => nowMs,
    onTransition: (transition) => options?.onTransition?.(transition.current.phase)
  });

  const registry = new SessionSyncRegistry<string, string>({
    reducer: createSessionSyncReducer<string, string>({
      applyEvent:
        options?.applyEvent ?? ((content, event) => ({ kind: "applied", content: content + event })),
      overflowStrategy: options?.overflowStrategy ?? "cold_resume",
      maxOverflowRestarts: options?.maxOverflowRestarts ?? 3
    }),
    execute: runtime.execute
  });

  const advanceBy = (ms: number): void => {
    const target = nowMs + ms;
    while (true) {
      const next = timers
        .filter((timer) => !timer.cancelled && timer.fireAt <= target)
        .sort((a, b) => a.fireAt - b.fireAt || a.id - b.id)[0];
      if (next === undefined) break;
      nowMs = next.fireAt;
      next.cancelled = true;
      next.onFire();
    }
    nowMs = target;
  };

  const pendingTimers = (): readonly FakeTimer[] => timers.filter((timer) => !timer.cancelled);

  const makeLive = (connection: OpenedConnection, sequence = 1, content = "ok"): void => {
    connection.emit({
      type: "snapshot",
      snapshot: { sequence, document: { content, run: { kind: "idle" } } }
    });
    connection.emit({ type: "live", caughtUpThrough: sequence });
  };

  const connectionAt = (index: number): OpenedConnection => {
    const connection = connections[index];
    if (connection === undefined) {
      throw new Error(`Expected connection at index ${index}`);
    }
    return connection;
  };

  return {
    runtime,
    registry,
    connections,
    connectionAt,
    lifecycle: lifecycleCtl,
    advanceBy,
    pendingTimers,
    makeLive
  };
}

describe("SessionSyncRuntime non-transport recovery", () => {
  test("recovers automatically to live after projection_error_received and resets retry budget on live", () => {
    let shouldThrow = true;
    const h = createHarness({
      onTransition: (phase) => {
        if (phase === SESSION_SYNC_STATE_PHASE.live && shouldThrow) {
          shouldThrow = false;
          throw new Error("bad projection");
        }
      }
    });
    const lease = h.registry.acquire({ sessionId: "s1", initialMode: "incremental" });
    expect(h.connections).toHaveLength(1);

    h.makeLive(h.connectionAt(0), 1, "v1");
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.failed);

    h.advanceBy(250);
    expect(h.connections).toHaveLength(2);

    h.makeLive(h.connectionAt(1), 2, "v2");
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.live);

    shouldThrow = true;
    lease.sync.dispatch({
      type: "projection_error_received",
      sessionId: "s1",
      generation: lease.sync.getSnapshot().generation,
      message: "second transient error"
    });
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.failed);

    h.advanceBy(250);
    expect(h.connections).toHaveLength(3);
    shouldThrow = false;
    h.makeLive(h.connectionAt(2), 3, "v3");
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.live);

    lease.release();
    h.runtime.dispose();
  });

  test("bounds automatic cold-resume retries for overflow to 2 attempts before settling", () => {
    const h = createHarness({ overflowStrategy: "fail" });
    const lease = h.registry.acquire({ sessionId: "s1", initialMode: "incremental" });
    expect(h.connections).toHaveLength(1);

    h.connectionAt(0).emit({ type: "overflow" });
    const firstFailed = lease.sync.getSnapshot();
    expect(firstFailed.phase).toBe(SESSION_SYNC_STATE_PHASE.failed);
    if (firstFailed.phase === SESSION_SYNC_STATE_PHASE.failed) {
      expect(firstFailed.failure.reason).toBe(SESSION_SYNC_FAILURE_REASON.overflow);
    }

    h.advanceBy(250);
    expect(h.connections).toHaveLength(2);
    h.connectionAt(1).emit({ type: "overflow" });
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.failed);

    h.advanceBy(1_000);
    expect(h.connections).toHaveLength(3);
    h.connectionAt(2).emit({ type: "overflow" });
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.failed);

    h.advanceBy(120_000);
    expect(h.connections).toHaveLength(3);
    expect(h.pendingTimers()).toHaveLength(0);

    lease.release();
    h.runtime.dispose();
  });

  test("recovers to live on the second bounded cold-resume attempt after overflow", () => {
    const h = createHarness({ overflowStrategy: "fail" });
    const lease = h.registry.acquire({ sessionId: "s1", initialMode: "incremental" });

    h.connectionAt(0).emit({ type: "overflow" });
    h.advanceBy(250);
    expect(h.connections).toHaveLength(2);

    h.connectionAt(1).emit({ type: "overflow" });
    h.advanceBy(1_000);
    expect(h.connections).toHaveLength(3);

    h.makeLive(h.connectionAt(2), 5, "recovered");
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.live);

    lease.release();
    h.runtime.dispose();
  });

  test("probes failed non-transport sessions once on service ready without looping on persistent failure", () => {
    const h = createHarness();
    const lease = h.registry.acquire({ sessionId: "s1", initialMode: "incremental" });

    h.connectionAt(0).emit({ type: "protocol_error", message: "corrupt frame" });
    const failed = lease.sync.getSnapshot();
    expect(failed.phase).toBe(SESSION_SYNC_STATE_PHASE.failed);
    if (failed.phase === SESSION_SYNC_STATE_PHASE.failed) {
      expect(failed.failure.reason).toBe(SESSION_SYNC_FAILURE_REASON.protocol);
    }

    h.advanceBy(60_000);
    expect(h.connections).toHaveLength(1);

    h.lifecycle.set(SERVICE_STATUS.starting);
    h.lifecycle.set(SERVICE_STATUS.ready);
    expect(h.connections).toHaveLength(2);

    h.connectionAt(1).emit({ type: "protocol_error", message: "still corrupt" });
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.failed);

    h.lifecycle.set(SERVICE_STATUS.starting);
    h.lifecycle.set(SERVICE_STATUS.ready);
    expect(h.connections).toHaveLength(2);

    lease.release();
    h.runtime.dispose();
  });

  test("recovers a settled overflow/projection session on service reconnect and resets state on explicit refresh_requested", () => {
    const h = createHarness({ overflowStrategy: "fail" });
    const lease = h.registry.acquire({ sessionId: "s1", initialMode: "incremental" });

    h.connectionAt(0).emit({ type: "overflow" });
    h.advanceBy(250);
    h.connectionAt(1).emit({ type: "overflow" });
    h.advanceBy(1_000);
    h.connectionAt(2).emit({ type: "overflow" });
    expect(h.connections).toHaveLength(3);
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.failed);

    h.lifecycle.set(SERVICE_STATUS.starting);
    h.lifecycle.set(SERVICE_STATUS.ready);
    expect(h.connections).toHaveLength(4);
    h.connectionAt(3).emit({ type: "overflow" });
    h.advanceBy(10_000);
    expect(h.connections).toHaveLength(4);

    lease.sync.dispatch({ type: "refresh_requested", sessionId: "s1" });
    expect(h.connections).toHaveLength(5);
    h.connectionAt(4).emit({ type: "overflow" });
    h.advanceBy(250);
    expect(h.connections).toHaveLength(6);

    h.makeLive(h.connectionAt(5), 10, "live again");
    expect(lease.sync.getSnapshot().phase).toBe(SESSION_SYNC_STATE_PHASE.live);

    lease.release();
    h.runtime.dispose();
  });
});
