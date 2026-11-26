import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  CONTEXT_SIZE,
  messageEnd,
  RUNTIME_RUN,
  type ActiveRunSnapshot
} from "@arden-hq/protocol/chat";
import { PROVIDER_COST } from "@arden-hq/protocol";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import {
  applySessionDocumentEvent,
  createSessionDocument,
  selectSessionDocument
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { SESSION_PROJECTION_RESULT_KIND } from "@/session-sync/stateMachineTypes";
import { createSessionUiCursor, projectSessionDocumentUi } from "@/session-sync/uiProjection";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { getState, setState } from "@/stores";
import { agentChatTranscript } from "@/features/chat/lib/agentChatTranscript";
import { agentPeekState } from "@/components/domain/preview/agentPeekState";
import {
  framed,
  idleHistory,
  runFinished,
  runStarted,
  toolResulted,
  toolStarted
} from "./chatEventFixtures";

const TOOL_ID = "t1";
const DRAFT_ID = "a1";
const REPLACEMENT_ID = "a2";
const REASONING_ID = "r1";

function applyOrThrow(
  content: SessionDocumentContent,
  event: FramedChatProjectionEvent
): SessionDocumentContent {
  const result = applySessionDocumentEvent(content, event);
  if (result.kind !== SESSION_PROJECTION_RESULT_KIND.applied) throw new Error(result.message);
  return result.content;
}

function activeRunSnapshot(runId: string, turnId: string, latestSeq: number): ActiveRunSnapshot {
  return {
    run_id: runId,
    turn_id: turnId,
    status: "running",
    started_at: "2026-11-26T00:00:00.000Z",
    updated_at: "2026-11-26T00:00:00.000Z",
    checkpoint_seq: 0,
    latest_event_seq: latestSeq,
    pending_approvals: [],
    pending_connections: [],
    waiting_tool_call_ids: []
  };
}

function findRow(items: ReadonlyArray<UiMessage>, id: string): UiMessage | undefined {
  return items.find((row) => row.id === id);
}

test("coalesced event projection matches live streaming, truncation, reset, retry, and agent peek", () => {
  const sessionId = "single-pipeline-equiv";
  const baseHistory = idleHistory({ sessionId });
  const initialDocument = createSessionDocument({ history: baseHistory, activeEvents: [] });
  const events: FramedChatProjectionEvent[] = [
    framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 }),
    framed(
      { type: "REASONING_MESSAGE_START", message_id: REASONING_ID, record: { kind: "unowned" } },
      { sessionId, sequence: 2 }
    ),
    framed(
      { type: "REASONING_MESSAGE_CONTENT", message_id: REASONING_ID, delta: "Think " },
      { sessionId, sequence: 3 }
    ),
    framed(
      { type: "REASONING_MESSAGE_CONTENT", message_id: REASONING_ID, delta: "step" },
      { sessionId, sequence: 4 }
    ),
    framed(
      { type: "REASONING_MESSAGE_END", message_id: REASONING_ID, ...messageEnd("Think step") },
      { sessionId, sequence: 5 }
    ),
    framed(toolStarted(TOOL_ID, "exec_command"), { sessionId, sequence: 6 }),
    framed(
      { type: "TOOL_CALL_ARGS", tool_call_id: TOOL_ID, execution: "runtime", delta: '{"cmd":' },
      { sessionId, sequence: 7 }
    ),
    framed(
      { type: "TOOL_CALL_ARGS", tool_call_id: TOOL_ID, execution: "runtime", delta: '"ls"}' },
      { sessionId, sequence: 8 }
    ),
    framed(
      {
        type: "TOOL_CALL_OUTPUT_DELTA",
        tool_call_id: TOOL_ID,
        execution: "runtime",
        stream: "stdout",
        delta: "A".repeat(40_000)
      },
      { sessionId, sequence: 9 }
    ),
    framed(
      {
        type: "TOOL_CALL_OUTPUT_DELTA",
        tool_call_id: TOOL_ID,
        execution: "runtime",
        stream: "stderr",
        delta: "B".repeat(30_000)
      },
      { sessionId, sequence: 10 }
    ),
    framed(
      { type: "TOOL_CALL_END", tool_call_id: TOOL_ID, execution: "runtime" },
      { sessionId, sequence: 11 }
    ),
    framed(
      {
        ...toolResulted(TOOL_ID, "exec_command", "ok"),
        source_refs: [{ kind: "chat_message", session_id: sessionId, message_id: "m0" }]
      },
      { sessionId, sequence: 12 }
    ),
    framed(
      { type: "TEXT_MESSAGE_START", message_id: DRAFT_ID, record: { kind: "unowned" } },
      { sessionId, sequence: 13 }
    ),
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: DRAFT_ID, delta: "Draft " },
      { sessionId, sequence: 14 }
    ),
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: DRAFT_ID, delta: "answer" },
      { sessionId, sequence: 15 }
    ),
    framed(
      { type: "TEXT_MESSAGE_END", message_id: DRAFT_ID, ...messageEnd("Draft answer") },
      { sessionId, sequence: 16 }
    )
  ];

  const { cursor } = createSessionUiCursor(initialDocument);
  let content = initialDocument.content;
  let runningDoc = initialDocument;
  for (const event of events) {
    content = applyOrThrow(content, event);
    runningDoc = { content, run: { kind: "running", runId: "run-1", turnId: "turn-1" } };
    cursor.apply(event, content);
    const changes = cursor.takeChanges();
    if (event.seq === 10) {
      const midSnapshot = projectSessionDocumentUi(runningDoc);
      const midActivity = midSnapshot.items.find((row) => row.role === UI_ROLE.activity);
      const midTool =
        midActivity?.role === UI_ROLE.activity
          ? midActivity.activity.items.find((item) => item.id === TOOL_ID)
          : undefined;
      const liveRow = [...changes.changed.values()].find((row) => row.role === UI_ROLE.activity);
      const liveTool =
        liveRow?.role === UI_ROLE.activity
          ? liveRow.activity.items.find((item) => item.id === TOOL_ID)
          : undefined;
      expect(midTool?.liveOutputTruncated).toBe(true);
      expect(midTool?.liveOutput).toBe(liveTool?.liveOutput);
    }
  }

  const snapDoc = createSessionDocument({
    history: {
      ...baseHistory,
      runtime: {
        ...baseHistory.runtime,
        checkpoint_seq: 0,
        latest_event_seq: 16,
        active_run: { kind: RUNTIME_RUN.active, run: activeRunSnapshot("run-1", "turn-1", 16) }
      }
    },
    activeEvents: events.map((event) => ({ ...event, replay: true }))
  });
  const projected = projectSessionDocumentUi(snapDoc);
  expect(projected.items).toEqual(projectSessionDocumentUi(runningDoc).items);
  expect(findRow(projected.items, DRAFT_ID)?.content).toBe("Draft answer");

  const peek = agentChatTranscript(selectSessionDocument(snapDoc), []);
  expect(peek.replies.map((reply) => reply.content)).toEqual(["Draft answer"]);
  expect(agentPeekState(selectSessionDocument(snapDoc), undefined).status).toBe("running");

  let next = applyOrThrow(
    content,
    framed(
      {
        type: "final_text_superseded",
        run_id: "run-1",
        state: "retrying",
        message_ids: [DRAFT_ID]
      },
      { sessionId, sequence: 17 }
    )
  );
  next = applyOrThrow(
    next,
    framed(
      { type: "TEXT_MESSAGE_START", message_id: REPLACEMENT_ID, record: { kind: "unowned" } },
      { sessionId, sequence: 18 }
    )
  );
  next = applyOrThrow(
    next,
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: REPLACEMENT_ID, delta: "Fixed answer" },
      { sessionId, sequence: 19 }
    )
  );
  const retryingUi = projectSessionDocumentUi({
    content: next,
    run: { kind: "running", runId: "run-1", turnId: "turn-1" }
  });
  const retryingDraft = findRow(retryingUi.items, DRAFT_ID);
  expect(retryingDraft?.role === UI_ROLE.assistant && retryingDraft.beingFixed).toBe(true);
  expect(findRow(retryingUi.items, REPLACEMENT_ID)).toBeUndefined();

  next = applyOrThrow(
    next,
    framed(
      {
        type: "final_text_superseded",
        run_id: "run-1",
        state: "replaced",
        message_ids: [DRAFT_ID]
      },
      { sessionId, sequence: 20 }
    )
  );
  const replacedUi = projectSessionDocumentUi({
    content: next,
    run: { kind: "running", runId: "run-1", turnId: "turn-1" }
  });
  expect(findRow(replacedUi.items, DRAFT_ID)).toBeUndefined();
  const replacement = findRow(replacedUi.items, REPLACEMENT_ID);
  expect(replacement?.content).toBe("Fixed answer");
  expect(replacement?.role === UI_ROLE.assistant && replacement.replacesAnswer).toBe(true);
  expect(replacement?.turn?.endedAt).toBeNull();

  next = applyOrThrow(
    next,
    framed(
      {
        type: "model_response_reset",
        run_id: "run-1",
        message_ids: [REPLACEMENT_ID],
        tool_call_ids: [TOOL_ID]
      },
      { sessionId, sequence: 21 }
    )
  );
  const resetUi = projectSessionDocumentUi({
    content: next,
    run: { kind: "running", runId: "run-1", turnId: "turn-1" }
  });
  expect(findRow(resetUi.items, REPLACEMENT_ID)).toBeUndefined();
  expect(resetUi.items.some((row) => row.role === UI_ROLE.activity)).toBe(false);

  next = applyOrThrow(
    next,
    framed(runFinished("run-1", "turn-1"), { sessionId, sequence: 22 })
  );
  expect(
    agentPeekState(selectSessionDocument({ content: next, run: { kind: "idle" } }), undefined)
      .status
  ).toBe("completed");
});

test("snapshot install preserves compacting state until cleared by progress", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  const saved = getState();
  const sessionId = "compacting-snapshot";
  const baseHistory = idleHistory({ sessionId });
  const openAndInstall = (activeEvents: ReadonlyArray<FramedChatProjectionEvent>) => {
    const latest = activeEvents.at(-1)?.seq ?? 0;
    const document = createSessionDocument({
      history: {
        ...baseHistory,
        runtime: {
          ...baseHistory.runtime,
          checkpoint_seq: 0,
          latest_event_seq: latest,
          active_run: {
            kind: RUNTIME_RUN.active,
            run: activeRunSnapshot("run-c", "turn-c", latest)
          }
        }
      },
      activeEvents: activeEvents.map((event) => ({ ...event, replay: true }))
    });
    const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
      applyEvent: applySessionDocumentEvent
    });
    const opened = reduce(
      createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({ sessionId }),
      { type: "observer_acquired", sessionId, initialMode: "cold" }
    ).state;
    const snapshot = { sequence: latest, document };
    const installed = reduce(opened, {
      type: "snapshot_received",
      sessionId,
      generation: opened.generation,
      snapshot
    }).state;
    getState().setCurrentSession(sessionId);
    materializeSessionSyncTransition({
      sessionId,
      generation: opened.generation,
      frame: { type: "snapshot", snapshot },
      previous: opened,
      current: installed
    });
  };
  try {
    openAndInstall([
      framed(runStarted(sessionId, "run-c", "turn-c"), { sessionId, sequence: 1 }),
      framed(
        {
          type: "compaction_started",
          run_id: "run-c",
          compaction_id: "c1",
          messages_before: 10
        },
        { sessionId, sequence: 2 }
      )
    ]);
    expect(getState().compacting).toBe(true);

    openAndInstall([
      framed(runStarted(sessionId, "run-c", "turn-c"), { sessionId, sequence: 1 }),
      framed(
        {
          type: "compaction_started",
          run_id: "run-c",
          compaction_id: "c1",
          messages_before: 10
        },
        { sessionId, sequence: 2 }
      ),
      framed(
        { type: "TEXT_MESSAGE_START", message_id: "after-c", record: { kind: "unowned" } },
        { sessionId, sequence: 3 }
      )
    ]);
    expect(getState().compacting).toBe(false);
  } finally {
    setState(saved);
    await GlobalRegistrator.unregister();
  }
});

test("interleaved parallel tool args and text deltas coalesce in O(1) entries past 1,024 deltas", () => {
  const sessionId = "interleaved-deltas";
  const toolOne = "tc1";
  const toolTwo = "tc2";
  const textId = "m-interleaved";
  let content = createSessionDocument({ history: idleHistory({ sessionId }), activeEvents: [] })
    .content;
  let sequence = 0;
  const push = (event: Parameters<typeof framed>[0]) => {
    content = applyOrThrow(content, framed(event, { sessionId, sequence: ++sequence }));
  };

  push(runStarted(sessionId, "run-i", "turn-i"));
  push(toolStarted(toolOne, "exec_command"));
  push(toolStarted(toolTwo, "exec_command"));
  push({ type: "TOOL_CALL_ARGS", tool_call_id: toolOne, execution: "runtime", delta: '{"a":"' });
  push({ type: "TOOL_CALL_ARGS", tool_call_id: toolTwo, execution: "runtime", delta: '{"b":"' });
  for (let i = 0; i < 600; i += 1) {
    push({ type: "TOOL_CALL_ARGS", tool_call_id: toolOne, execution: "runtime", delta: "x" });
    push({ type: "TOOL_CALL_ARGS", tool_call_id: toolTwo, execution: "runtime", delta: "y" });
  }
  push({ type: "TOOL_CALL_ARGS", tool_call_id: toolOne, execution: "runtime", delta: '"}' });
  push({ type: "TOOL_CALL_ARGS", tool_call_id: toolTwo, execution: "runtime", delta: '"}' });
  push({ type: "TOOL_CALL_END", tool_call_id: toolOne, execution: "runtime" });
  push({ type: "TOOL_CALL_END", tool_call_id: toolTwo, execution: "runtime" });

  push({ type: "TEXT_MESSAGE_START", message_id: textId, record: { kind: "unowned" } });
  for (let i = 0; i < 1_100; i += 1) {
    push({ type: "TEXT_MESSAGE_CONTENT", message_id: textId, delta: "a" });
    push({
      type: "token_usage",
      run_id: "run-i",
      scope: "run",
      usage: {
        prompt: i,
        completion: i,
        total: i * 2,
        cache_read: 0,
        cache_write: 0,
        cost: { kind: PROVIDER_COST.unreported }
      },
      context: { kind: CONTEXT_SIZE.unmeasured },
      message_count: 1
    });
  }
  expect(content.events.length).toBeLessThan(15);

  const expectedText = "a".repeat(1_100);
  push({ type: "TEXT_MESSAGE_END", message_id: textId, ...messageEnd(expectedText) });
  expect(content.events.length).toBeLessThan(15);

  const projected = projectSessionDocumentUi({
    content,
    run: { kind: "running", runId: "run-i", turnId: "turn-i" }
  });
  const activity = projected.items.find((row) => row.role === UI_ROLE.activity);
  const items = activity?.role === UI_ROLE.activity ? activity.activity.items : [];
  expect(items.find((item) => item.id === toolOne)?.args).toBe(`{"a":"${"x".repeat(600)}"}`);
  expect(items.find((item) => item.id === toolTwo)?.args).toBe(`{"b":"${"y".repeat(600)}"}`);
  expect(findRow(projected.items, textId)?.content).toBe(expectedText);
});
