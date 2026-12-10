import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ChatProjectionEvent, FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  applySessionDocumentEvents,
  createSessionDocument,
  createSessionStreamEvent
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { getState, setState } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { framed, idleHistory, runFinished, runStarted, toolStarted } from "./chatEventFixtures";

test("a live run end closes the run's tool rows before the run id clears", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  const saved = getState();
  const sessionId = "run-end-live";
  const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
    applyEvents: applySessionDocumentEvents
  });
  const opened = reduce(
    createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({ sessionId }),
    { type: "observer_acquired", sessionId, initialMode: "cold" }
  ).state;
  const { generation } = opened;
  const snapshot = {
    sequence: 0,
    document: createSessionDocument({ history: idleHistory({ sessionId }), activeEvents: [] })
  };
  let state = reduce(opened, { type: "snapshot_received", sessionId, generation, snapshot }).state;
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
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "events", events: [event] },
      previous,
      current: state
    });
  };
  try {
    getState().setCurrentSession(sessionId);
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "snapshot", snapshot },
      previous: opened,
      current: state
    });
    send(runStarted(sessionId, "run"));
    send(toolStarted("tool", "exec_command"));
    send(runFinished("run"));
    const activity = [...getState().messages.values()].find(
      (message) => message.role === UI_ROLE.activity
    );
    expect(activity?.role === UI_ROLE.activity && activity.activity.done).toBe(true);
    expect(getState().currentRunId).toBeNull();
  } finally {
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});
