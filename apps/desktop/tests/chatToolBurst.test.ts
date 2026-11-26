import { UI_ROLE } from "@/stores/message-types";
import { turnMeta } from "@/stores/turn-meta";
import { assistantRow, userRow } from "@/stores/ui-message";
import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ServerEvent } from "@arden-hq/protocol";
import type { HistoryResponse } from "@arden-hq/protocol/chat";
import {
  applySessionDocumentEvent,
  createSessionDocument,
  createSessionStreamEvent,
  type SessionDocumentContent
} from "@/session-sync/document";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { getState, setState } from "@/stores";

const TOOL_ITEM_ID = "tool";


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
  const history: HistoryResponse = {
    messages: [],
    active_work_tail: null,
    runtime: {
      session_id: sessionId,
      latest_event_seq: 0,
      checkpoint_seq: 0,
      active_run: null,
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page: { has_more_before: false, has_more_after: false },
    context_budget: {
      model: null,
      hard_limit: null,
      compaction_trigger: null,
      input_tokens: 0,
      message_count: 0
    }
  };
  const document = createSessionDocument({ history, activeEvents: [] });
  const reduce = createSessionSyncReducer<SessionDocumentContent, ServerEvent>({
    applyEvent: applySessionDocumentEvent
  });
  const closed = createSessionSyncState<SessionDocumentContent, ServerEvent>({ sessionId });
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
  const send = (payload: ServerEvent) => {
    const event = createSessionStreamEvent({
      sessionId,
      event: { ...payload, session_id: sessionId, seq: ++sequence }
    });
    const previous = state;
    state = reduce(previous, { type: "event_received", sessionId, generation, event }).state;
    expect(state.appliedSequence).toBe(sequence);
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "event", event },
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
    send({ type: "TOOL_CALL_OUTPUT_DELTA", tool_call_id: "tool", delta, stream });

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
    send({ type: "RUN_STARTED", run_id: "run", turn_id: "turn", timestamp: 1 });
    send({ type: "TOOL_CALL_START", tool_call_id: "tool", tool_call_name: "exec_command" });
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
    send({ type: "TOOL_CALL_RESULT", tool_call_id: "tool", name: "exec_command", content: "final" });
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
