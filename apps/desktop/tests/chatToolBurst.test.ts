import { UI_ROLE } from "@/stores/message-types";
import { assistantRow, turnMeta, userRow } from "@/stores/ui-message";
import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ChatProjectionEvent, FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  applySessionDocumentEvents,
  createSessionDocument,
  createSessionStreamEvent,
  selectSessionDocument
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { getState, setState } from "@/stores";
import { applyAcceptedServerEvent } from "@/stores/chat-stream";
import { toolResultPatchFrom } from "@/stores/live-transcript";
import { framed, idleHistory, runStarted, toolResulted, toolStarted } from "./chatEventFixtures";

const TOOL_ITEM_ID = "tool";

test("a live agent spawn refreshes the session list", () => {
  const event = framed(
    {
      ...toolResulted(TOOL_ITEM_ID, "agent_spawn", "Agent started"),
      data: {
        kind: "attached",
        value: {
          child_agent: {
            session_id: "child",
            session_ref: "child-ref",
            run_id: "child-run",
            status: "running",
            mode: "work"
          }
        }
      }
    },
    { sessionId: "parent", sequence: 1 }
  );
  expect(applyAcceptedServerEvent(event)).toContainEqual({ type: "refresh_sessions" });
});

test("live tool results preserve error, retryable, and duration fields", () => {
  const event = framed(
    {
      ...toolResulted(TOOL_ITEM_ID, "exec_command", "Failed"),
      is_error: true,
      retry: "retryable",
      duration_ms: 1024
    },
    { sessionId: "chat", sequence: 1 }
  );
  if (event.type !== "TOOL_CALL_RESULT") return;
  expect(toolResultPatchFrom(event)).toMatchObject({
    result: "Failed",
    error: true,
    retryable: true,
    durationMs: 1024
  });
});

test("a session snapshot retains the latest Code Mode trace across sparse progress", () => {
  const sessionId = "code-mode-reopen";
  const history = idleHistory({ sessionId, sequence: 4 });
  const toolProgress = (phases: string[], sequence: number) =>
    framed(
      {
        type: "TOOL_CALL_PROGRESS",
        tool_call_id: TOOL_ITEM_ID,
        execution: "runtime",
        message: "Working",
        data: { kind: "attached", value: { kind: "code_mode", phases, tools: [], agents: [] } }
      },
      { sessionId, sequence }
    );
  const document = createSessionDocument({
    history: { ...history, runtime: { ...history.runtime, checkpoint_seq: 0 } },
    activeEvents: [
      framed(runStarted(sessionId, "run"), { sessionId, sequence: 1 }),
      framed(toolStarted(TOOL_ITEM_ID, "code_mode"), { sessionId, sequence: 2 }),
      toolProgress(["Collecting records"], 3),
      toolProgress([], 4)
    ].map((event) => ({ ...event, replay: true }))
  });
  const projected = selectSessionDocument(document);
  const activity = projected.items.find((item) => item.role === UI_ROLE.activity);
  const item =
    activity?.role === UI_ROLE.activity
      ? activity.activity.items.find((candidate) => candidate.id === TOOL_ITEM_ID)
      : undefined;
  expect(item?.codeModeTrace?.phases).toEqual(["Collecting records"]);
});

test("tool output batches by frame and flushes before completion", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  const saved = getState();
  const savedRequest = globalThis.requestAnimationFrame;
  const savedCancel = globalThis.cancelAnimationFrame;
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  };
  globalThis.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };

  const sessionId = "tool-output-burst";
  const history = idleHistory({ sessionId });
  const document = createSessionDocument({ history, activeEvents: [] });
  const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
    applyEvents: applySessionDocumentEvents
  });
  const closed = createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({ sessionId });
  const opened = reduce(closed, {
    type: "observer_acquired",
    sessionId,
    initialMode: "cold"
  }).state;
  const { generation } = opened;
  const snapshot = { sequence: 0, document };
  let state = reduce(opened, {
    type: "snapshot_received",
    sessionId,
    generation,
    snapshot
  }).state;
  let sequence = 0;
  const send = (payload: ChatProjectionEvent) => {
    const event = createSessionStreamEvent({
      sessionId,
      event: framed(payload, { sessionId, sequence: ++sequence })
    });
    const previous = state;
    state = reduce(previous, {
      type: "events_received",
      sessionId,
      generation,
      events: [event]
    }).state;
    expect(state.appliedSequence).toBe(sequence);
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "events", events: [event] },
      previous,
      current: state
    });
  };
  const tool = () => {
    const store = getState();
    const id = store.activityItemIndex.get("tool");
    const row = id === undefined ? undefined : store.messages.get(id);
    return row?.role === UI_ROLE.activity
      ? row.activity.items.find((item) => item.id === TOOL_ITEM_ID)
      : undefined;
  };
  const output = (delta: string, stream: "stdout" | "stderr") =>
    send({ type: "TOOL_CALL_OUTPUT_DELTA", tool_call_id: "tool", delta, stream, execution: "runtime" });

  try {
    getState().setCurrentSession(sessionId);
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "snapshot", snapshot },
      previous: opened,
      current: state
    });
    getState().setHistory([
      assistantRow({ id: "earlier", content: "Earlier answer" }),
      userRow({
        id: "turn",
        turnId: "turn",
        content: "Continue",
        turn: turnMeta({ startedAt: 1, endedAt: 2, durationMs: 1 })
      })
    ]);
    send(runStarted(sessionId, "run"));
    send(toolStarted("tool", "exec_command"));
    output("first", "stdout");
    output("-second", "stdout");
    output("error", "stderr");
    output("-last", "stdout");

    expect(tool()?.liveOutput).toBeNull();
    expect(frames.size).toBe(1);
    for (const [id, frame] of frames) {
      frames.delete(id);
      frame(0);
    }
    expect(tool()?.liveOutput).toBe("first-second\n[stderr]\nerror-last");

    output("-before-result", "stdout");
    send(toolResulted("tool", "exec_command", "final"));
    expect(tool()?.result).toBe("final");
    expect(tool()?.liveOutput).toBeNull();
    expect(frames.size).toBe(0);
  } finally {
    setState(saved);
    Object.assign(globalThis, {
      requestAnimationFrame: savedRequest,
      cancelAnimationFrame: savedCancel
    });
    await GlobalRegistrator.unregister();
  }
});
