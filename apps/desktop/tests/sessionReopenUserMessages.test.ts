import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  CHAT_SENT_FROM,
  FORWARDED_FROM,
  messageEnd,
  RUN_CAUSE,
  SENT_FROM
} from "@arden-hq/protocol/chat";
import {
  applySessionDocumentEvents,
  canRetainSessionDocument,
  createSessionDocument
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { SessionSyncRegistry } from "@/session-sync/registry";
import { SessionSyncRuntime } from "@/session-sync/runtime";
import type { SessionSyncTransportFrame } from "@/session-sync/runtimeTypes";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { getState, setState } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { isHiddenUserRow } from "@/stores/transcript-display";
import { turnMeta, userRow } from "@/stores/ui-message";
import { framed, idleHistory, runFinished, runStarted } from "./chatEventFixtures";

function makeSyncHarness() {
  const opens: Array<{ readonly sessionId: string; readonly afterSequence: number | undefined }> =
    [];
  const framesBySession = new Map<
    string,
    (frame: SessionSyncTransportFrame<SessionDocumentContent, FramedChatProjectionEvent>) => void
  >();

  const runtime = new SessionSyncRuntime<
    SessionDocumentContent,
    FramedChatProjectionEvent,
    { readonly sessionId: string },
    ReturnType<typeof setTimeout>
  >({
    transport: {
      open: async ({ sessionId, afterSequence, onFrame }) => {
        opens.push({ sessionId, afterSequence });
        framesBySession.set(sessionId, onFrame);
        return { sessionId };
      },
      close: async ({ connection }) => {
        framesBySession.delete(connection.sessionId);
      }
    },
    timers: {
      schedule: ({ delayMs, onFire }) => setTimeout(onFire, delayMs),
      cancel: ({ timer }) => clearTimeout(timer)
    },
    watchdogMs: 60_000,
    onTransition: (transition) => materializeSessionSyncTransition(transition)
  });

  const registry = new SessionSyncRegistry<SessionDocumentContent, FramedChatProjectionEvent>({
    reducer: createSessionSyncReducer({ applyEvents: applySessionDocumentEvents }),
    execute: runtime.execute,
    canRetain: canRetainSessionDocument
  });

  return { opens, framesBySession, runtime, registry };
}

test("reopening chat A after A -> B -> A preserves user messages on incremental resume", async () => {
  GlobalRegistrator.register();
  const saved = getState();
  const { opens, framesBySession, runtime, registry } = makeSyncHarness();

  try {
    const sessionA = "chat-a-hydrated";
    const sessionB = "chat-b-hydrated";
    const userMessageId = "user-msg-1";
    const assistantMessageId = "asst-msg-1";

    getState().setCurrentSession(sessionA);
    const leaseA1 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    const emitA1 = framesBySession.get(sessionA);
    if (!emitA1) throw new Error("expected open transport for session A");

    emitA1({
      type: "snapshot",
      snapshot: {
        sequence: 0,
        document: createSessionDocument({
          history: idleHistory({ sessionId: sessionA, sequence: 0 }),
          activeEvents: []
        })
      }
    });
    emitA1({ type: "live", caughtUpThrough: 0 });

    getState().appendLocalMessage(
      userRow({
        id: userMessageId,
        turnId: userMessageId,
        sourceMessageId: userMessageId,
        content: "hello from A",
        replyTo: [{ messageId: "prev-1", role: "assistant", content: "earlier" }],
        turn: turnMeta({ startedAt: 1, endedAt: null, durationMs: null })
      })
    );

    emitA1({
      type: "events",
      events: [
        {
          sequence: 1,
          payload: framed(
            {
              type: "RUN_STARTED",
              run_id: "run-1",
              session_id: sessionA,
              turn_id: userMessageId,
              causes: [
                {
                  kind: RUN_CAUSE.userMessage,
                  content: "hello from A",
                  reply_to: [{ message_id: "prev-1", role: "assistant", content: "earlier" }],
                  sent_from: { kind: SENT_FROM.surface, surface: CHAT_SENT_FROM.cli },
                  forwarded_from: {
                    kind: FORWARDED_FROM.forwarded,
                    session_id: "src-session",
                    session_ref: "chat~src",
                    message_id: "src-msg"
                  }
                }
              ]
            },
            { sessionId: sessionA, sequence: 1 }
          ),
          run: { kind: "started", runId: "run-1", turnId: userMessageId }
        }
      ]
    });
    emitA1({
      type: "events",
      events: [
        {
          sequence: 2,
          payload: framed(
            {
              type: "TEXT_MESSAGE_START",
              message_id: assistantMessageId,
              record: { kind: "unowned" }
            },
            { sessionId: sessionA, sequence: 2 }
          ),
          run: { kind: "unchanged" }
        }
      ]
    });
    emitA1({
      type: "events",
      events: [
        {
          sequence: 3,
          payload: framed(
            {
              type: "TEXT_MESSAGE_END",
              message_id: assistantMessageId,
              ...messageEnd("reply from A")
            },
            { sessionId: sessionA, sequence: 3 }
          ),
          run: { kind: "unchanged" }
        }
      ]
    });
    emitA1({
      type: "events",
      events: [
        {
          sequence: 4,
          payload: framed(runFinished("run-1", userMessageId), { sessionId: sessionA, sequence: 4 }),
          run: { kind: "terminal", runId: "run-1", turnId: userMessageId }
        }
      ]
    });

    getState().setCurrentSession(sessionB);
    leaseA1.release();

    getState().setCurrentSession(sessionA);
    const leaseA2 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    expect(opens.at(-1)).toEqual({ sessionId: sessionA, afterSequence: 4 });

    const emitA2 = framesBySession.get(sessionA);
    if (!emitA2) throw new Error("expected reopened transport for session A");
    emitA2({ type: "live", caughtUpThrough: 4 });

    const reopenedUser = getState().messages.get(userMessageId);
    const reopenedAssistant = getState().messages.get(assistantMessageId);
    expect(reopenedUser?.role).toBe(UI_ROLE.user);
    if (reopenedUser?.role === UI_ROLE.user) {
      expect(reopenedUser.content).toBe("hello from A");
      expect(reopenedUser.turnShell).toBe(false);
      expect(reopenedUser.sourceMessageId).toBe(userMessageId);
      expect(reopenedUser.replyTo).toEqual([
        { messageId: "prev-1", role: "assistant", content: "earlier" }
      ]);
      expect(reopenedUser.sentFrom).toBe(CHAT_SENT_FROM.cli);
      expect(reopenedUser.forwardedFrom).toEqual({
        sessionId: "src-session",
        sessionRef: "chat~src",
        messageId: "src-msg"
      });
      expect(isHiddenUserRow(reopenedUser)).toBe(false);
    }
    expect(reopenedAssistant?.content).toBe("reply from A");

    leaseA2.release();
  } finally {
    runtime.dispose();
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});

test("reopening chat A after an unresolved live turnShell skips retention and requests a fresh snapshot", async () => {
  GlobalRegistrator.register();
  const saved = getState();
  const { opens, framesBySession, runtime, registry } = makeSyncHarness();

  try {
    const sessionA = "chat-a-shell";
    const sessionB = "chat-b-shell";
    const userMessageId = "user-msg-legacy";

    getState().setCurrentSession(sessionA);
    const leaseA1 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    const emitA = framesBySession.get(sessionA);
    if (!emitA) throw new Error("expected open transport for session A");

    emitA({
      type: "snapshot",
      snapshot: {
        sequence: 0,
        document: createSessionDocument({
          history: idleHistory({ sessionId: sessionA, sequence: 0 }),
          activeEvents: []
        })
      }
    });
    emitA({ type: "live", caughtUpThrough: 0 });
    emitA({
      type: "events",
      events: [
        {
          sequence: 1,
          payload: framed(runStarted(sessionA, "run-legacy", userMessageId), {
            sessionId: sessionA,
            sequence: 1
          }),
          run: { kind: "started", runId: "run-legacy", turnId: userMessageId }
        }
      ]
    });
    emitA({
      type: "events",
      events: [
        {
          sequence: 2,
          payload: framed(runFinished("run-legacy", userMessageId), {
            sessionId: sessionA,
            sequence: 2
          }),
          run: { kind: "terminal", runId: "run-legacy", turnId: userMessageId }
        }
      ]
    });

    getState().setCurrentSession(sessionB);
    leaseA1.release();

    getState().setCurrentSession(sessionA);
    const leaseA2 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    expect(opens.at(-1)).toEqual({ sessionId: sessionA, afterSequence: undefined });

    leaseA2.release();
  } finally {
    runtime.dispose();
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});

test("question_answer turns stay hidden without triggering unresolved turnShell eviction", async () => {
  GlobalRegistrator.register();
  const saved = getState();
  const { opens, framesBySession, runtime, registry } = makeSyncHarness();

  try {
    const sessionA = "chat-a-question";
    const sessionB = "chat-b-question";

    getState().setCurrentSession(sessionA);
    const leaseA1 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    const emitA = framesBySession.get(sessionA);
    if (!emitA) throw new Error("expected open transport for session A");

    emitA({
      type: "snapshot",
      snapshot: {
        sequence: 0,
        document: createSessionDocument({
          history: idleHistory({ sessionId: sessionA, sequence: 0 }),
          activeEvents: []
        })
      }
    });
    emitA({ type: "live", caughtUpThrough: 0 });
    emitA({
      type: "events",
      events: [
        {
          sequence: 1,
          payload: framed(
            {
              type: "RUN_STARTED",
              run_id: "run-qa",
              session_id: sessionA,
              turn_id: "turn-qa",
              causes: [{ kind: RUN_CAUSE.questionAnswer, question_id: "q-1" }]
            },
            { sessionId: sessionA, sequence: 1 }
          ),
          run: { kind: "started", runId: "run-qa", turnId: "turn-qa" }
        }
      ]
    });
    emitA({
      type: "events",
      events: [
        {
          sequence: 2,
          payload: framed(runFinished("run-qa", "turn-qa"), { sessionId: sessionA, sequence: 2 }),
          run: { kind: "terminal", runId: "run-qa", turnId: "turn-qa" }
        }
      ]
    });

    const qaRow = getState().messages.get("turn-qa");
    expect(qaRow?.role).toBe(UI_ROLE.user);
    if (qaRow?.role === UI_ROLE.user) {
      expect(qaRow.turnShell).toBe(false);
      expect(qaRow.questionAnswerId).toBe("q-1");
      expect(isHiddenUserRow(qaRow)).toBe(true);
    }

    getState().setCurrentSession(sessionB);
    leaseA1.release();

    getState().setCurrentSession(sessionA);
    const leaseA2 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    expect(opens.at(-1)).toEqual({ sessionId: sessionA, afterSequence: 2 });

    leaseA2.release();
  } finally {
    runtime.dispose();
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});

test("reopening an empty chat at sequence 0 reuses retained authoritative state while refreshing cleanly", async () => {
  GlobalRegistrator.register();
  const saved = getState();
  const { opens, framesBySession, runtime, registry } = makeSyncHarness();

  try {
    const sessionA = "chat-a-empty";
    const sessionB = "chat-b-empty";

    getState().setCurrentSession(sessionA);
    const leaseA1 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    const emitA1 = framesBySession.get(sessionA);
    if (!emitA1) throw new Error("expected open transport for session A");

    emitA1({
      type: "snapshot",
      snapshot: {
        sequence: 0,
        document: createSessionDocument({
          history: idleHistory({ sessionId: sessionA, sequence: 0 }),
          activeEvents: []
        })
      }
    });
    emitA1({ type: "live", caughtUpThrough: 0 });

    getState().setCurrentSession(sessionB);
    leaseA1.release();
    expect(registry.hasRetained(sessionA)).toBe(true);

    getState().setCurrentSession(sessionA);
    const leaseA2 = registry.acquire({ sessionId: sessionA, initialMode: "incremental" });
    const reopened = leaseA2.sync.getSnapshot();
    expect(reopened.projection.kind).toBe("authoritative");
    expect(reopened.phase).toBe("resuming");
    expect(opens.at(-1)).toEqual({ sessionId: sessionA, afterSequence: undefined });

    leaseA2.release();
  } finally {
    runtime.dispose();
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});
