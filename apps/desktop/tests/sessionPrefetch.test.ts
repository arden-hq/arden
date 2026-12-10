import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { messageEnd } from "@arden-hq/protocol/chat";
import {
  applySessionDocumentEvent,
  applySessionDocumentEvents,
  createSessionDocument
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { createSessionPrefetcher } from "@/session-sync/prefetch";
import { SessionSyncRegistry } from "@/session-sync/registry";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { getState, setState } from "@/stores";
import { framed, idleHistory, runStarted } from "./chatEventFixtures";

interface ScheduledTimer {
  readonly id: number;
  readonly delayMs: number;
  readonly run: () => void;
  cancelled: boolean;
}

function createFakeScheduler() {
  let nextId = 1;
  const timers = new Map<number, ScheduledTimer>();
  const schedule = (delayMs: number, run: () => void) => {
    const id = nextId++;
    const timer: ScheduledTimer = { id, delayMs, run, cancelled: false };
    timers.set(id, timer);
    return () => {
      timer.cancelled = true;
      timers.delete(id);
    };
  };
  const fireAll = (delayMs?: number) => {
    for (const timer of [...timers.values()]) {
      if (delayMs !== undefined && timer.delayMs !== delayMs) continue;
      if (timer.cancelled) continue;
      timers.delete(timer.id);
      timer.run();
    }
  };
  return { schedule, timers, fireAll };
}

function createHarness(activeSessionId: string | null = "active-chat") {
  let currentSessionId = activeSessionId;
  const resumed: string[] = [];
  const closed: string[] = [];
  const scheduler = createFakeScheduler();
  const registry = new SessionSyncRegistry<string, string>({
    reducer: createSessionSyncReducer<string, string>({
      applyEvents: (content, events) => ({ kind: "applied", content: `${content}${events.join("")}` })
    }),
    execute: (command) => {
      if (command.type === "resume") resumed.push(command.sessionId);
      if (command.type === "close_transport") closed.push(command.sessionId);
    }
  });
  const prefetcher = createSessionPrefetcher({
    acquire: (sessionId) => registry.acquire({ sessionId, initialMode: "incremental" }),
    getActiveSessionId: () => currentSessionId,
    isLeased: (sessionId) => registry.get({ sessionId }) !== undefined,
    isRetained: (sessionId) => registry.hasRetained(sessionId),
    schedule: scheduler.schedule
  });
  const deliverLive = (sessionId: string, content = `doc:${sessionId}`, sequence = 1) => {
    const sync = registry.get({ sessionId });
    if (sync === undefined) throw new Error(`missing sync for ${sessionId}`);
    const generation = sync.getSnapshot().generation;
    sync.dispatch({
      type: "snapshot_received",
      sessionId,
      generation,
      snapshot: { sequence, document: { content, run: { kind: "idle" } } }
    });
    sync.dispatch({
      type: "live_received",
      sessionId,
      generation,
      caughtUpThrough: sequence
    });
  };
  return {
    registry,
    prefetcher,
    scheduler,
    resumed,
    closed,
    deliverLive,
    setActiveSessionId: (next: string | null) => {
      currentSessionId = next;
    }
  };
}

const flushMicrotasks = (): Promise<void> => Promise.resolve();

test("prefetch warms a session into retained cache on live and releases the lease cleanly", async () => {
  const harness = createHarness();

  expect(harness.prefetcher.prefetch("chat-1")).toBe(true);
  expect(harness.prefetcher.activeCount()).toBe(1);
  expect(harness.registry.size).toBe(1);
  expect(harness.resumed).toEqual(["chat-1"]);
  expect(harness.registry.hasRetained("chat-1")).toBe(false);

  harness.deliverLive("chat-1", "warm-body", 7);
  await flushMicrotasks();

  expect(harness.prefetcher.activeCount()).toBe(0);
  expect(harness.registry.size).toBe(0);
  expect(harness.scheduler.timers.size).toBe(0);
  expect(harness.closed).toEqual(["chat-1"]);
  expect(harness.registry.hasRetained("chat-1")).toBe(true);

  const reopened = harness.registry.acquire({ sessionId: "chat-1", initialMode: "incremental" });
  expect(reopened.sync.getSnapshot().projection).toEqual({
    kind: "authoritative",
    document: { content: "warm-body", run: { kind: "idle" } }
  });
  expect(reopened.sync.getSnapshot().appliedSequence).toBe(7);
  reopened.release();
});

test("prefetch skips empty, active, already-retained, already-leased, and in-flight sessions and respects concurrency cap", async () => {
  const harness = createHarness("active-chat");

  expect(harness.prefetcher.prefetch("")).toBe(false);
  expect(harness.prefetcher.prefetch(null)).toBe(false);
  expect(harness.prefetcher.prefetch(undefined)).toBe(false);
  expect(harness.prefetcher.prefetch("active-chat")).toBe(false);

  const existingLease = harness.registry.acquire({
    sessionId: "leased-chat",
    initialMode: "incremental"
  });
  expect(harness.prefetcher.prefetch("leased-chat")).toBe(false);
  existingLease.release();

  expect(harness.prefetcher.prefetch("chat-1")).toBe(true);
  expect(harness.prefetcher.prefetch("chat-1")).toBe(false);
  expect(harness.prefetcher.prefetch("chat-2")).toBe(true);
  expect(harness.prefetcher.prefetch("chat-3")).toBe(false);
  expect(harness.prefetcher.activeCount()).toBe(2);

  harness.deliverLive("chat-1");
  await flushMicrotasks();

  expect(harness.registry.hasRetained("chat-1")).toBe(true);
  expect(harness.prefetcher.prefetch("chat-1")).toBe(false);
  expect(harness.prefetcher.prefetch("chat-3")).toBe(true);
  expect(harness.prefetcher.activeCount()).toBe(2);

  harness.prefetcher.dispose();
  expect(harness.prefetcher.activeCount()).toBe(0);
  expect(harness.registry.size).toBe(0);
  expect(harness.scheduler.timers.size).toBe(0);
});

test("prefetch releases on timeout and failure without leaking leases", async () => {
  const harness = createHarness();

  expect(harness.prefetcher.prefetch("slow-chat")).toBe(true);
  expect(harness.registry.size).toBe(1);
  expect(harness.scheduler.timers.size).toBe(1);

  harness.scheduler.fireAll(2_000);

  expect(harness.prefetcher.activeCount()).toBe(0);
  expect(harness.registry.size).toBe(0);
  expect(harness.registry.hasRetained("slow-chat")).toBe(false);
  expect(harness.closed).toEqual(["slow-chat"]);

  expect(harness.prefetcher.prefetch("broken-chat")).toBe(true);
  const brokenSync = harness.registry.get({ sessionId: "broken-chat" });
  if (brokenSync === undefined) throw new Error("missing sync for broken-chat");
  brokenSync.dispatch({
    type: "protocol_error_received",
    sessionId: "broken-chat",
    generation: brokenSync.getSnapshot().generation,
    message: "bad frame"
  });
  await flushMicrotasks();

  expect(harness.prefetcher.activeCount()).toBe(0);
  expect(harness.registry.size).toBe(0);
  expect(harness.scheduler.timers.size).toBe(0);
  expect(harness.registry.hasRetained("broken-chat")).toBe(false);
});

test("hover debounce cancels on leave and yields to immediate pointerdown prefetch", () => {
  const harness = createHarness();

  const cancel = harness.prefetcher.schedule("hover-a");
  expect(harness.prefetcher.activeCount()).toBe(0);
  cancel();
  harness.scheduler.fireAll(60);
  expect(harness.prefetcher.activeCount()).toBe(0);

  harness.prefetcher.schedule("hover-b");
  harness.prefetcher.schedule("hover-c");
  harness.prefetcher.cancelScheduled("hover-b");
  harness.scheduler.fireAll(60);
  expect(harness.resumed).toEqual(["hover-c"]);
  expect(harness.prefetcher.activeCount()).toBe(1);

  harness.prefetcher.schedule("hover-d");
  expect(harness.prefetcher.prefetch("hover-d")).toBe(true);
  expect(harness.resumed).toEqual(["hover-c", "hover-d"]);
  harness.scheduler.fireAll(60);
  expect(harness.resumed).toEqual(["hover-c", "hover-d"]);

  harness.prefetcher.dispose();
});

test("registry retains up to 32 sessions before evicting the oldest", async () => {
  const harness = createHarness();

  for (let i = 1; i <= 33; i += 1) {
    const id = `session-${i}`;
    expect(harness.prefetcher.prefetch(id)).toBe(true);
    harness.deliverLive(id, `body-${i}`, i);
    await flushMicrotasks();
  }

  expect(harness.registry.hasRetained("session-1")).toBe(false);
  expect(harness.registry.hasRetained("session-2")).toBe(true);
  expect(harness.registry.hasRetained("session-33")).toBe(true);
});

function buildTextDocument(sessionId: string, messageId: string, text: string) {
  const events: FramedChatProjectionEvent[] = [
    framed(runStarted(sessionId, `run-${sessionId}`, `turn-${sessionId}`), {
      sessionId,
      sequence: 1
    }),
    framed(
      { type: "TEXT_MESSAGE_START", message_id: messageId, record: { kind: "unowned" } },
      { sessionId, sequence: 2 }
    ),
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: messageId, delta: text },
      { sessionId, sequence: 3 }
    ),
    framed(
      { type: "TEXT_MESSAGE_END", message_id: messageId, ...messageEnd(text) },
      { sessionId, sequence: 4 }
    )
  ];
  let content = createSessionDocument({ history: idleHistory({ sessionId }), activeEvents: [] })
    .content;
  for (const event of events) {
    const applied = applySessionDocumentEvent(content, event);
    if (applied.kind !== "applied") throw new Error(applied.message);
    content = applied.content;
  }
  return { content, run: { kind: "idle" as const } };
}

test("background prefetched session transitions do not disturb the active chat store", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  const saved = getState();
  try {
    const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
      applyEvents: applySessionDocumentEvents
    });
    const activeSessionId = "active-chat";
    const activeOpened = reduce(
      createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({
        sessionId: activeSessionId
      }),
      { type: "observer_acquired", sessionId: activeSessionId, initialMode: "incremental" }
    ).state;
    const activeSnapshot = {
      sequence: 4,
      document: buildTextDocument(activeSessionId, "active-msg-1", "Keep me intact")
    };
    const activeInstalled = reduce(activeOpened, {
      type: "snapshot_received",
      sessionId: activeSessionId,
      generation: activeOpened.generation,
      snapshot: activeSnapshot
    }).state;
    getState().setCurrentSession(activeSessionId);
    materializeSessionSyncTransition({
      sessionId: activeSessionId,
      generation: activeOpened.generation,
      frame: { type: "snapshot", snapshot: activeSnapshot },
      previous: activeOpened,
      current: activeInstalled
    });

    const bgSessionId = "prefetched-bg-chat";
    const bgOpened = reduce(
      createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({
        sessionId: bgSessionId
      }),
      { type: "observer_acquired", sessionId: bgSessionId, initialMode: "incremental" }
    ).state;
    const bgSnapshot = {
      sequence: 4,
      document: buildTextDocument(bgSessionId, "bg-msg-1", "Background content")
    };
    const bgCatchingUp = reduce(bgOpened, {
      type: "snapshot_received",
      sessionId: bgSessionId,
      generation: bgOpened.generation,
      snapshot: bgSnapshot
    }).state;
    const bgLive = reduce(bgCatchingUp, {
      type: "live_received",
      sessionId: bgSessionId,
      generation: bgOpened.generation,
      caughtUpThrough: 4
    }).state;

    materializeSessionSyncTransition({
      sessionId: bgSessionId,
      generation: bgOpened.generation,
      frame: { type: "snapshot", snapshot: bgSnapshot },
      previous: bgOpened,
      current: bgCatchingUp
    });
    materializeSessionSyncTransition({
      sessionId: bgSessionId,
      generation: bgOpened.generation,
      frame: { type: "live", caughtUpThrough: 4 },
      previous: bgCatchingUp,
      current: bgLive
    });

    expect(getState().currentSessionId).toBe("active-chat");
    expect(getState().order).toEqual(["turn-active-chat", "active-msg-1"]);
    expect(getState().messages.get("active-msg-1")?.content).toBe("Keep me intact");
    expect(getState().messages.has("bg-msg-1")).toBe(false);
  } finally {
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});

test("prefetch reserves stream slots for foreground opens and cancelAll releases unrelated leases", () => {
  const harness = createHarness("active-chat");
  const guarded = createSessionPrefetcher({
    acquire: (sessionId) => harness.registry.acquire({ sessionId, initialMode: "incremental" }),
    getActiveSessionId: () => "active-chat",
    isLeased: (sessionId) => harness.registry.get({ sessionId }) !== undefined,
    isRetained: (sessionId) => harness.registry.hasRetained(sessionId),
    getActiveLeaseCount: () => harness.registry.size,
    schedule: harness.scheduler.schedule
  });

  const activeLease = harness.registry.acquire({
    sessionId: "active-chat",
    initialMode: "incremental"
  });
  const peekLease = harness.registry.acquire({
    sessionId: "peek-chat",
    initialMode: "incremental"
  });

  expect(guarded.prefetch("hover-1")).toBe(true);
  expect(harness.registry.size).toBe(3);
  expect(guarded.prefetch("hover-2")).toBe(false);

  guarded.cancelAll("hover-2");
  expect(guarded.activeCount()).toBe(0);
  expect(harness.registry.size).toBe(2);

  expect(guarded.prefetch("hover-2")).toBe(true);
  guarded.cancelAll("hover-2");
  expect(guarded.activeCount()).toBe(1);

  guarded.dispose();
  peekLease.release();
  activeLease.release();
});
