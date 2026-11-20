import { UI_ROLE } from "@/stores/types";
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
import { createSessionSyncReducer, createSessionSyncState } from "@/session-sync/stateMachine";
import { getState, setState, useStore, type UiMessage } from "@/stores";
import {
  buildTranscriptDisplay,
  turnsContinuingWork,
  withTranscriptDisplayRows
} from "@/stores/transcript-display";

test("tool output batches by frame, flushes before completion, and stays in its chat", async () => {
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
      ? row.activity.items.find((item) => item.id === "tool")
      : undefined;
  };
  const output = (delta: string, stream: "stdout" | "stderr") =>
    send({ type: "TOOL_CALL_OUTPUT_DELTA", tool_call_id: "tool", delta, stream });

  let transcriptWrites = 0;
  const unlisten = useStore.subscribe((current, previous) => {
    if (current.messages !== previous.messages) transcriptWrites += 1;
  });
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
      { id: "earlier", role: UI_ROLE.assistant, content: "Earlier answer" },
      {
        id: "turn",
        turnId: "turn",
        role: UI_ROLE.user,
        content: "Continue",
        turn: { startedAt: 1, endedAt: 2, durationMs: 1 }
      }
    ]);
    send({ type: "RUN_STARTED", run_id: "run", turn_id: "turn", timestamp: 1 });
    send({ type: "TOOL_CALL_START", tool_call_id: "tool", tool_call_name: "exec_command" });
    const { transcriptDisplay: display, localTranscript, order, messages } = getState();
    expect(localTranscript.openedTurns.get("turn")).toEqual({ runId: "run", startedAt: 1 });
    expect(messages.get("turn")?.turn).toEqual({ startedAt: 1, endedAt: null, durationMs: null });
    const activityId = getState().activityItemIndex.get("tool");
    expect(display.get(activityId ?? "")?.agentTerminalCount).toBe(1);
    transcriptWrites = 0;
    output("first", "stdout");
    output("-second", "stdout");
    output("error", "stderr");
    output("-last", "stdout");

    expect(tool()?.liveOutput).toBeUndefined();
    expect(frames.size).toBe(1);
    for (const [id, frame] of frames) {
      frames.delete(id);
      frame(0);
    }
    expect(tool()?.liveOutput).toBe("first-second\n[stderr]\nerror-last");
    expect(transcriptWrites).toBe(1);
    expect(getState().transcriptDisplay).toBe(display);
    expect(getState().order).toBe(order);
    expect([...getState().messages.keys()]).toEqual(order);
    expect(getState().localTranscript).toBe(localTranscript);
    expect(getState().messages.get("turn")).toBe(messages.get("turn"));

    output("-before-result", "stdout");
    send({ type: "TOOL_CALL_RESULT", tool_call_id: "tool", name: "exec_command", content: "final" });
    expect(tool()?.result).toBe("final");
    expect(tool()?.liveOutput).toBeUndefined();
    expect(frames.size).toBe(0);
    send({ type: "RUN_FINISHED", run_id: "run", turn_id: "turn", timestamp: 4 });
    expect(getState().localTranscript.openedTurns.size).toBe(0);
    expect(getState().messages.get("turn")?.turn).toMatchObject({ endedAt: 4, durationMs: 3 });

    send({ type: "RUN_STARTED", run_id: "another-run", turn_id: "another-turn", timestamp: 5 });
    send({ type: "TOOL_CALL_START", tool_call_id: "other-tool", tool_call_name: "exec_command" });
    send({
      type: "TOOL_CALL_OUTPUT_DELTA",
      tool_call_id: "other-tool",
      delta: "belongs to the old chat",
      stream: "stdout"
    });
    expect(frames.size).toBe(1);
    getState().setCurrentSession("another-chat");
    const newChatMessages = getState().messages;
    for (const [id, frame] of frames) {
      frames.delete(id);
      frame(0);
    }
    expect(getState().messages).toBe(newChatMessages);
    expect(getState().activityItemIndex.size).toBe(0);
  } finally {
    unlisten();
    setState(saved);
    Object.assign(globalThis, {
      requestAnimationFrame: savedRequest,
      cancelAnimationFrame: savedCancel
    });
    await GlobalRegistrator.unregister();
  }
});

test("transcript metadata advances for prompt and question changes", () => {
  const automation: UiMessage = {
    role: UI_ROLE.automation,
    id: "automation",
    content: "",
    automation: { taskId: "task", name: "Automation", prompt: "Check", contextMode: "continue" }
  };
  const user: UiMessage = { role: UI_ROLE.user, id: "request", turnId: "turn", content: "Follow up" };
  const order = [automation.id, user.id];
  const display = buildTranscriptDisplay(
    new Map([
      [automation.id, automation],
      [user.id, user]
    ])
  );
  expect(display.get(automation.id)?.hasAutomationPrompt).toBe(false);
  expect(display.get(user.id)?.questionAnswerId).toBeUndefined();
  expect(turnsContinuingWork(order, display).size).toBe(0);

  const updated = withTranscriptDisplayRows(display, [
    { ...automation, content: "Run now" },
    { ...user, questionAnswerId: "question", startsTurn: false, continuesWork: true }
  ]);
  expect(updated.get(automation.id)?.hasAutomationPrompt).toBe(true);
  expect(updated.get(user.id)?.questionAnswerId).toBe("question");
  expect(turnsContinuingWork(order, updated).has("turn")).toBe(true);
});
