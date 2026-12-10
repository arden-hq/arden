import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ApprovalNeededEvent, FramedChatProjectionEvent } from "@arden-hq/protocol";
import { messageEnd, RUNTIME_RUN } from "@arden-hq/protocol/chat";
import {
  activityItemOf,
  patchActivityItemDelta,
  withMergedActivityItem
} from "@/stores/activity-item";
import type { ServerEventEffect } from "@/stores/chat-stream";
import { approvalAddress } from "@/stores/decision-receipts";
import { applyLiveTranscriptEvents, liveTranscriptFromHistory } from "@/stores/live-transcript";
import { UI_ROLE } from "@/stores/message-types";
import { activityRow, assistantRow, userRow } from "@/stores/ui-message";
import { getState, setState } from "@/stores";
import {
  applySessionDocumentEvent,
  applySessionDocumentEvents,
  createSessionDocument,
  createSessionStreamEvent,
  selectSessionDocument
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import {
  configureServerEffectRunner,
  materializeSessionSyncTransition
} from "@/session-sync/materializer";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import type { SessionSyncTransportFrame } from "@/session-sync/runtimeTypes";
import { createDesktopSessionSyncTransport } from "@/session-sync/transport";
import {
  framed,
  idleHistory,
  runFinished,
  runStarted,
  toolResulted,
  toolStarted
} from "./chatEventFixtures";

function makeToolHistory(sessionId: string, rowCount: number, itemCount: number) {
  const rows = [];
  for (let i = 0; i < rowCount; i += 1) {
    rows.push(
      i % 2 === 0
        ? userRow({ id: `u-${i}`, turnId: `turn-${i}`, content: `prompt ${i}` })
        : assistantRow({ id: `a-${i}`, turnId: `turn-${i - 1}`, content: `reply ${i}` })
    );
  }
  const items = [];
  for (let j = 0; j < itemCount; j += 1) {
    items.push(
      activityItemOf({
        id: `tool-${j}`,
        toolCallId: `tool-${j}`,
        kind: "exec_command",
        target: "exec_command",
        semanticKind: null
      })
    );
  }
  rows.push(
    activityRow({
      id: "act-main",
      turnId: "turn-active",
      content: "",
      activity: { items, label: "Calling", done: false }
    })
  );
  const base = idleHistory({ sessionId, sequence: 0 });
  return {
    ...base,
    transcript: { ...base.transcript, rows, active_activity_id: "act-main" }
  };
}

function approvalEvent(sessionId: string, runId: string, toolId: string): ApprovalNeededEvent {
  return {
    type: "approval_needed",
    run_id: runId,
    tool_id: toolId,
    name: "write_file",
    action: "write",
    asked: { kind: "unrecorded" },
    preview: { kind: "no_preview" },
    diff: { kind: "no_diff" },
    session_id: sessionId,
    rule_places: [],
    can_attach_folder_to_space: false,
    grant_folder: { kind: "none" },
    card: { kind: "plain" },
    decision_route: { source_kind: "run", source_session_id: sessionId, basis: "source_v1" },
    asker: { kind: "chat" },
    actions: {
      kind: "permission",
      headline: "Allow Write file?",
      primary: { label: "Allow once", decision: "approve" },
      reject: { label: "Deny", decision: "reject" },
      standing: [],
      alternative: { kind: "none" },
      editable: false,
      allows_shortcut: true,
      detail: { kind: "none" }
    }
  };
}

test("applyLiveTranscriptEvents preserves caller immutability and matches sequential application", () => {
  const sessionId = "cow-immutability";
  const history = makeToolHistory(sessionId, 40, 20);
  const initial = liveTranscriptFromHistory(history);
  const initialMessages = initial.messages;
  const initialPendingToolCalls = initial.pendingToolCalls;
  const initialActivity = initialMessages.get("act-main");
  expect(initialActivity?.role).toBe(UI_ROLE.activity);
  if (initialActivity?.role !== UI_ROLE.activity) return;
  const initialItems = initialActivity.activity.items;
  const initialMessagesSnapshot = new Map(initialMessages);
  const initialItemsSnapshot = initialItems.slice();

  const events: FramedChatProjectionEvent[] = [];
  for (let i = 0; i < 60; i += 1) {
    events.push(
      framed(
        {
          type: "TOOL_CALL_OUTPUT_DELTA",
          tool_call_id: `tool-${i % 20}`,
          execution: "runtime",
          stream: i % 5 === 0 ? "stderr" : "stdout",
          delta: `chunk-${i}\n`
        },
        { sessionId, sequence: i + 1 }
      )
    );
  }
  const batchStep = applyLiveTranscriptEvents(initial, events);

  expect(initial.messages).toBe(initialMessages);
  expect(initial.pendingToolCalls).toBe(initialPendingToolCalls);
  expect(initial.messages.size).toBe(initialMessagesSnapshot.size);
  for (const [id, row] of initialMessagesSnapshot) {
    expect(initial.messages.get(id)).toBe(row);
  }
  expect(initialItems).toEqual(initialItemsSnapshot);
  expect(initialItems[0]?.liveOutput).toBeNull();

  let sequential = initial;
  for (const event of events) sequential = applyLiveTranscriptEvents(sequential, [event]).state;
  expect(batchStep.state.messages.get("act-main")).toEqual(sequential.messages.get("act-main"));
});

test("applyLiveTranscriptEvents keeps open activity rows open for non-ASCII Unicode whitespace and closes on visible text", () => {
  const sessionId = "unicode-blank";
  const history = makeToolHistory(sessionId, 2, 1);
  const initial = liveTranscriptFromHistory(history);

  const afterUnicodeBlank = applyLiveTranscriptEvents(initial, [
    framed(
      { type: "TEXT_MESSAGE_START", message_id: "m-1", record: { kind: "unowned" } },
      { sessionId, sequence: 1 }
    ),
    framed(
      {
        type: "TEXT_MESSAGE_CONTENT",
        message_id: "m-1",
        delta: "\u00A0\u2000\u200A\u3000\uFEFF"
      },
      { sessionId, sequence: 2 }
    )
  ]).state;

  const openActivity = afterUnicodeBlank.messages.get("act-main");
  expect(afterUnicodeBlank.activeActivityId).toBe("act-main");
  expect(openActivity?.role === UI_ROLE.activity && openActivity.activity.done).toBe(false);

  const afterVisibleText = applyLiveTranscriptEvents(afterUnicodeBlank, [
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: "m-1", delta: "Done" },
      { sessionId, sequence: 3 }
    )
  ]).state;

  const closedActivity = afterVisibleText.messages.get("act-main");
  expect(afterVisibleText.activeActivityId).toBeNull();
  expect(closedActivity?.role === UI_ROLE.activity && closedActivity.activity.done).toBe(true);
});

test("applyLiveTranscriptEvents rebuilds stale activity item positions instead of dropping deltas", () => {
  const sessionId = "stale-position-cache";
  const first = activityItemOf({
    id: "tool-0",
    toolCallId: "tool-0",
    kind: "exec_command",
    target: "exec_command",
    semanticKind: null
  });
  const second = activityItemOf({
    id: "tool-1",
    toolCallId: "tool-1",
    kind: "exec_command",
    target: "exec_command",
    semanticKind: null
  });
  const items = [first, second];
  const base = idleHistory({ sessionId, sequence: 0 });
  const history = {
    ...base,
    transcript: {
      ...base.transcript,
      rows: [
        activityRow({
          id: "act-main",
          turnId: "turn-active",
          content: "",
          activity: { items, label: "Calling", done: false }
        })
      ],
      active_activity_id: "act-main"
    }
  };
  const initial = liveTranscriptFromHistory(history);
  items[0] = second;
  items[1] = first;

  const next = applyLiveTranscriptEvents(initial, [
    framed(
      {
        type: "TOOL_CALL_OUTPUT_DELTA",
        tool_call_id: "tool-0",
        execution: "runtime",
        stream: "stdout",
        delta: "recovered"
      },
      { sessionId, sequence: 1 }
    )
  ]).state;

  const updated = next.messages.get("act-main");
  expect(updated?.role).toBe(UI_ROLE.activity);
  if (updated?.role === UI_ROLE.activity) {
    expect(updated.activity.items[0]?.id).toBe("tool-1");
    expect(updated.activity.items[1]?.id).toBe("tool-0");
    expect(updated.activity.items[1]?.liveOutput).toBe("recovered");
  }
});

test("applyTranscriptEvents batches store updates while keeping prior item references immutable", () => {
  const saved = getState();
  const sessionId = "store-batch-cow";
  const history = makeToolHistory(sessionId, 30, 15);
  const initial = liveTranscriptFromHistory(history);
  const initialItems =
    initial.messages.get("act-main")?.role === UI_ROLE.activity
      ? initial.messages.get("act-main")
      : undefined;
  expect(initialItems?.role).toBe(UI_ROLE.activity);
  if (initialItems?.role !== UI_ROLE.activity) return;
  const previousItemsRef = initialItems.activity.items;

  try {
    setState({
      messages: initial.messages,
      order: initial.order,
      activeActivityId: initial.activeActivityId,
      activityItemIndex: initial.activityItemIndex,
      currentTurnId: "turn-active",
      currentRunId: "run-1",
      transcriptProjection: {
        pendingResultPatches: new Map(),
        pendingToolCalls: new Map([["tool-0", ""]]),
        reasoningMessageIds: new Map(),
        activeAssistantMessageId: null
      }
    });

    const deltas: FramedChatProjectionEvent[] = [
      framed(
        { type: "TOOL_CALL_ARGS", tool_call_id: "tool-0", execution: "runtime", delta: '{"cmd":' },
        { sessionId, sequence: 1 }
      ),
      framed(
        {
          type: "TOOL_CALL_ARGS",
          tool_call_id: "tool-0",
          execution: "runtime",
          delta: '"ls -la"}'
        },
        { sessionId, sequence: 2 }
      ),
      ...Array.from({ length: 25 }, (_, i) =>
        framed(
          {
            type: "TOOL_CALL_OUTPUT_DELTA",
            tool_call_id: `tool-${i % 15}`,
            execution: "runtime",
            stream: "stdout",
            delta: `out-${i}`
          },
          { sessionId, sequence: i + 3 }
        )
      )
    ];

    getState().applyTranscriptEvents(deltas, false);

    expect(previousItemsRef[0]?.args).toBeNull();
    expect(previousItemsRef[0]?.liveOutput).toBeNull();

    const updated = getState().messages.get("act-main");
    expect(updated?.role).toBe(UI_ROLE.activity);
    if (updated?.role === UI_ROLE.activity) {
      expect(updated.activity.items[0]?.args).toBe('{"cmd":"ls -la"}');
      expect(updated.activity.items[0]?.target).toBe('exec_command(cmd="ls -la")');
      expect(updated.activity.items[0]?.liveOutput).toBe("out-0out-15");
    }
  } finally {
    setState(saved, true);
  }
});

test("createSessionDocument replays activeEvents identically to sequential applySessionDocumentEvent without mutating history rows", () => {
  const sessionId = "replay-parity";
  const base = makeToolHistory(sessionId, 25, 10);
  const history = {
    ...base,
    runtime: {
      ...base.runtime,
      checkpoint_seq: 0,
      latest_event_seq: 14,
      active_run: {
        kind: RUNTIME_RUN.active,
        run: {
          run_id: "run-1",
          turn_id: "turn-1",
          status: "running" as const,
          started_at: "2026-11-26T00:00:00.000Z",
          updated_at: "2026-11-26T00:00:00.000Z",
          checkpoint_seq: 0,
          latest_event_seq: 14,
          pending_approvals: [],
          pending_connections: [],
          waiting_tool_call_ids: []
        }
      }
    }
  };
  const activeEvents: FramedChatProjectionEvent[] = [
    framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 }),
    framed(toolStarted("t-new", "exec_command"), { sessionId, sequence: 2 }),
    framed(
      {
        type: "TOOL_CALL_ARGS",
        tool_call_id: "t-new",
        execution: "runtime",
        delta: '{"cmd":"pwd","__display_title__":"Check dir"}'
      },
      { sessionId, sequence: 3 }
    ),
    framed(
      {
        type: "TOOL_CALL_OUTPUT_DELTA",
        tool_call_id: "t-new",
        execution: "runtime",
        stream: "stdout",
        delta: "/app\n"
      },
      { sessionId, sequence: 4 }
    ),
    framed(
      {
        type: "TOOL_CALL_OUTPUT_DELTA",
        tool_call_id: "t-new",
        execution: "runtime",
        stream: "stderr",
        delta: "warn\n"
      },
      { sessionId, sequence: 5 }
    ),
    framed(
      { type: "TOOL_CALL_END", tool_call_id: "t-new", execution: "runtime" },
      { sessionId, sequence: 6 }
    ),
    framed(toolResulted("t-new", "exec_command", "done"), { sessionId, sequence: 7 }),
    framed(
      { type: "TEXT_MESSAGE_START", message_id: "draft-1", record: { kind: "unowned" } },
      { sessionId, sequence: 8 }
    ),
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: "draft-1", delta: "First draft" },
      { sessionId, sequence: 9 }
    ),
    framed(
      {
        type: "final_text_superseded",
        run_id: "run-1",
        state: "retrying",
        message_ids: ["draft-1"]
      },
      { sessionId, sequence: 10 }
    ),
    framed(
      { type: "TEXT_MESSAGE_START", message_id: "draft-2", record: { kind: "unowned" } },
      { sessionId, sequence: 11 }
    ),
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: "draft-2", delta: "Better answer" },
      { sessionId, sequence: 12 }
    ),
    framed(
      {
        type: "final_text_superseded",
        run_id: "run-1",
        state: "replaced",
        message_ids: ["draft-1"]
      },
      { sessionId, sequence: 13 }
    ),
    framed(
      { type: "TEXT_MESSAGE_END", message_id: "draft-2", ...messageEnd("Better answer") },
      { sessionId, sequence: 14 }
    )
  ].map((event) => ({ ...event, replay: true }));

  const historyActivity = base.transcript.rows.find((r) => r.id === "act-main");
  const historyItemsBefore =
    historyActivity?.role === UI_ROLE.activity ? historyActivity.activity.items.slice() : [];

  const batchDoc = createSessionDocument({ history, activeEvents });

  if (historyActivity?.role === UI_ROLE.activity) {
    expect(historyActivity.activity.items).toEqual(historyItemsBefore);
  }

  const baseDoc = createSessionDocument({
    history,
    activeEvents: []
  });
  let seqContent: SessionDocumentContent = { ...baseDoc.content, throughSequence: 0 };
  for (const event of activeEvents) {
    const applied = applySessionDocumentEvent(seqContent, event);
    expect(applied.kind).toBe("applied");
    if (applied.kind === "applied") seqContent = applied.content;
  }
  const sequentialDoc = { ...baseDoc, content: { ...seqContent, throughSequence: 14 } };

  expect(selectSessionDocument(batchDoc)).toEqual(selectSessionDocument(sequentialDoc));
});

test("patchActivityItemDelta matches withMergedActivityItem and preserves reference stability and call facts", () => {
  const baseItem = activityItemOf({
    id: "tool-1",
    toolCallId: "tool-1",
    kind: "code_mode",
    target: "code_mode",
    semanticKind: "code",
    args: '{"x":1}',
    displayTitle: "Run script",
    liveOutput: "hello",
    liveOutputTruncated: false,
    codeModeTrace: {
      phases: ["Phase 1"],
      tools: [
        {
          toolCallId: "sub-1",
          name: "edit_file",
          status: "completed",
          changesState: true,
          args: {},
          preview: "edited",
          changeEvidence: {
            operation_id: "op-sub-1",
            run_id: "run-1",
            tool_call_id: "sub-1",
            call_outcome: "applied",
            entries: [],
            omitted_entries: 0,
            child_runs: [],
            child_runs_truncated: false,
            child_evidence: "read_child_work",
            freshness: "snapshot_refresh_on_history_read",
            scope: "originating_call",
            coverage: "linked_only",
            retention: "tool_trace_and_owner_history"
          }
        }
      ],
      agents: [],
      detached: null
    }
  });
  const row = activityRow({
    id: "act-1",
    turnId: "t-1",
    content: "",
    activity: { items: [baseItem], label: "Calling", done: false }
  });

  expect(
    patchActivityItemDelta(baseItem, {
      kind: "args",
      args: '{"x":1}',
      displayTitle: "Run script",
      target: "code_mode"
    })
  ).toBe(baseItem);

  const nextArgs = patchActivityItemDelta(baseItem, {
    kind: "args",
    args: '{"x":2}',
    displayTitle: "Run script 2",
    target: "code_mode(x=2)"
  });
  const mergedArgs = withMergedActivityItem(row, "tool-1", {
    args: '{"x":2}',
    displayTitle: "Run script 2",
    target: "code_mode(x=2)"
  });
  expect(mergedArgs?.role === UI_ROLE.activity ? mergedArgs.activity.items[0] : undefined).toEqual(
    nextArgs
  );

  expect(
    patchActivityItemDelta(baseItem, {
      kind: "output",
      liveOutput: "hello",
      liveOutputTruncated: false
    })
  ).toBe(baseItem);

  const nextOutput = patchActivityItemDelta(baseItem, {
    kind: "output",
    liveOutput: "hello\n[stderr]\nerr",
    liveOutputTruncated: true
  });
  const mergedOutput = withMergedActivityItem(row, "tool-1", {
    liveOutput: "hello\n[stderr]\nerr",
    liveOutputTruncated: true
  });
  expect(
    mergedOutput?.role === UI_ROLE.activity ? mergedOutput.activity.items[0] : undefined
  ).toEqual(nextOutput);

  const sparseTrace = {
    phases: ["Phase 1"],
    tools: [
      {
        toolCallId: "sub-1",
        name: "edit_file",
        status: "completed" as const,
        changesState: true,
        args: {},
        preview: "edited",
        changeEvidence: null
      }
    ],
    agents: [],
    detached: null
  };
  expect(patchActivityItemDelta(baseItem, { kind: "progress", codeModeTrace: sparseTrace })).toBe(
    baseItem
  );

  const updatedTrace = {
    ...sparseTrace,
    phases: ["Phase 1", "Phase 2"]
  };
  const nextProgress = patchActivityItemDelta(baseItem, {
    kind: "progress",
    codeModeTrace: updatedTrace
  });
  const mergedProgress = withMergedActivityItem(row, "tool-1", { codeModeTrace: updatedTrace });
  expect(
    mergedProgress?.role === UI_ROLE.activity ? mergedProgress.activity.items[0] : undefined
  ).toEqual(nextProgress);
  expect(nextProgress.codeModeTrace?.tools[0]?.changeEvidence).toEqual(
    baseItem.codeModeTrace?.tools[0]?.changeEvidence
  );
});

test("stateMachine installSnapshot and transport coalesce multi-event bursts into single batch transitions", async () => {
  const sessionId = "sync-batch";
  const history = idleHistory({ sessionId });
  const snapshotDoc = createSessionDocument({ history, activeEvents: [] });
  let batchCalls = 0;
  const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
    applyEvents: (content, events) => {
      batchCalls += 1;
      return applySessionDocumentEvents(content, events);
    }
  });

  let state = createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({
    sessionId
  });
  state = reduce(state, { type: "observer_acquired", sessionId, initialMode: "cold" }).state;
  const generation = state.generation;

  const streamEvents = [
    createSessionStreamEvent({
      sessionId,
      event: framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 })
    }),
    createSessionStreamEvent({
      sessionId,
      event: framed(
        { type: "TEXT_MESSAGE_START", message_id: "m-1", record: { kind: "unowned" } },
        { sessionId, sequence: 2 }
      )
    }),
    createSessionStreamEvent({
      sessionId,
      event: framed(
        { type: "TEXT_MESSAGE_CONTENT", message_id: "m-1", delta: "Hello " },
        { sessionId, sequence: 3 }
      )
    }),
    createSessionStreamEvent({
      sessionId,
      event: framed(
        { type: "TEXT_MESSAGE_CONTENT", message_id: "m-1", delta: "world" },
        { sessionId, sequence: 4 }
      )
    })
  ];

  state = reduce(state, {
    type: "events_received",
    sessionId,
    generation,
    events: streamEvents
  }).state;
  state = reduce(state, {
    type: "live_received",
    sessionId,
    generation,
    caughtUpThrough: 4
  }).state;
  expect(state.phase).toBe("resuming");

  state = reduce(state, {
    type: "snapshot_received",
    sessionId,
    generation,
    snapshot: { sequence: 0, document: snapshotDoc }
  }).state;

  expect(state.phase).toBe("live");
  expect(state.appliedSequence).toBe(4);
  expect(batchCalls).toBe(1);
  if (state.projection.kind === "authoritative") {
    expect(state.projection.document.content.live.messages.get("m-1")?.content).toBe("Hello world");
  }

  const tailEvents = [
    createSessionStreamEvent({
      sessionId,
      event: framed(
        { type: "TEXT_MESSAGE_CONTENT", message_id: "m-1", delta: "!" },
        { sessionId, sequence: 5 }
      )
    }),
    createSessionStreamEvent({
      sessionId,
      event: framed(runFinished("run-1", "turn-1"), { sessionId, sequence: 6 })
    })
  ];
  state = reduce(state, {
    type: "events_received",
    sessionId,
    generation,
    events: tailEvents
  }).state;
  expect(batchCalls).toBe(2);
  expect(state.appliedSequence).toBe(6);

  let dataCallback:
    | ((payload: { connectionId: string; events?: ReadonlyArray<unknown> }) => void)
    | undefined;
  const receivedFrames: SessionSyncTransportFrame<
    SessionDocumentContent,
    FramedChatProjectionEvent
  >[] = [];
  const transport = createDesktopSessionSyncTransport({
    events: {
      connectSession: async () => "conn-1",
      disconnect: async () => {},
      onData: (cb) => {
        dataCallback = cb;
        return () => {
          dataCallback = undefined;
        };
      }
    }
  });
  const connection = await transport.open({
    sessionId,
    generation: 1,
    onFrame: (frame) => receivedFrames.push(frame)
  });
  await Promise.resolve();
  dataCallback?.({
    connectionId: "conn-1",
    events: [
      framed(runStarted(sessionId, "run-2", "turn-2"), { sessionId, sequence: 7 }),
      framed(
        { type: "TEXT_MESSAGE_START", message_id: "m-2", record: { kind: "unowned" } },
        { sessionId, sequence: 8 }
      ),
      {
        type: "stream_live",
        session_id: sessionId,
        seq: 8,
        timestamp: 1,
        replay: false,
        caught_up_through: 8
      }
    ]
  });
  await connection.close();

  expect(receivedFrames.map((frame) => frame.type)).toEqual(["events", "live"]);
  const firstFrame = receivedFrames[0];
  expect(firstFrame?.type === "events" ? firstFrame.events.length : 0).toBe(2);
});

type MaterializerStep =
  | { readonly kind: "events"; readonly events: readonly FramedChatProjectionEvent[] }
  | { readonly kind: "action"; readonly run: () => void };

async function runMaterializerScenario(
  sessionId: string,
  steps: readonly MaterializerStep[],
  delivery: "single" | "batched"
) {
  GlobalRegistrator.register({ url: "http://localhost" });
  const saved = getState();
  const effects: ServerEventEffect[] = [];
  configureServerEffectRunner((emitted) => effects.push(...emitted));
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

  const dispatchSingle = (raw: FramedChatProjectionEvent) => {
    const event = createSessionStreamEvent({ sessionId, event: raw });
    const previous = state;
    state = reduce(previous, { type: "event_received", sessionId, generation, event }).state;
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "event", event },
      previous,
      current: state
    });
  };
  const dispatchBatch = (rawEvents: readonly FramedChatProjectionEvent[]) => {
    const events = rawEvents.map((raw) => createSessionStreamEvent({ sessionId, event: raw }));
    const previous = state;
    state = reduce(previous, { type: "events_received", sessionId, generation, events }).state;
    materializeSessionSyncTransition({
      sessionId,
      generation,
      frame: { type: "events", events },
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

    for (const step of steps) {
      if (step.kind === "action") {
        step.run();
        continue;
      }
      if (delivery === "single" || step.events.length === 1) {
        for (const event of step.events) dispatchSingle(event);
      } else {
        dispatchBatch(step.events);
      }
    }

    const current = getState();
    return {
      order: [...current.order],
      messages: current.order.map((id) => current.messages.get(id)),
      running: current.running,
      currentRunId: current.currentRunId,
      currentTurnId: current.currentTurnId,
      inputTakenRunId: current.inputTakenRunId,
      activeActivityId: current.activeActivityId,
      pendingApprovals: current.pendingApprovals,
      decisionReceipts: current.decisionReceipts,
      acceptedRunObservation: current.acceptedRunObservation,
      effects
    };
  } finally {
    configureServerEffectRunner(() => {});
    setState(saved, true);
    await GlobalRegistrator.unregister();
  }
}

test("materializer ignores discarded duplicate approval_needed events in a batch identically to single-event delivery", async () => {
  const sessionId = "mat-dup-approval";
  const duplicateAsk = framed(approvalEvent(sessionId, "run-1", "tool-1"), {
    sessionId,
    sequence: 2
  });
  const steps: MaterializerStep[] = [
    {
      kind: "events",
      events: [
        framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 }),
        duplicateAsk
      ]
    },
    {
      kind: "action",
      run: () => {
        const address = approvalAddress({ runId: "run-1", toolId: "tool-1", askedAt: null });
        if (address === undefined) throw new Error("expected approval address");
        getState().startDecision({ address, sessionId, attempt: "attempt-1" });
        getState().answerDecision({ address, sessionId, attempt: "attempt-1" });
      }
    },
    {
      kind: "events",
      events: [
        duplicateAsk,
        framed(
          { type: "TEXT_MESSAGE_START", message_id: "m-1", record: { kind: "unowned" } },
          { sessionId, sequence: 3 }
        ),
        framed(
          { type: "TEXT_MESSAGE_END", message_id: "m-1", ...messageEnd("Proceeding") },
          { sessionId, sequence: 4 }
        ),
        duplicateAsk
      ]
    }
  ];

  const single = await runMaterializerScenario(sessionId, steps, "single");
  const batched = await runMaterializerScenario(sessionId, steps, "batched");

  expect(batched.pendingApprovals).toEqual([]);
  expect(batched.decisionReceipts).toHaveLength(1);
  expect(batched).toEqual(single);
});

test("materializer preserves inputTakenRunId and RUN_STARTED observation sequence across batched retry transitions", async () => {
  const sessionId = "mat-retry-reading";
  const steps: MaterializerStep[] = [
    {
      kind: "events",
      events: [
        framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 }),
        framed(
          { type: "TEXT_MESSAGE_START", message_id: "draft-1", record: { kind: "unowned" } },
          { sessionId, sequence: 2 }
        ),
        framed(
          { type: "TEXT_MESSAGE_END", message_id: "draft-1", ...messageEnd("Draft") },
          { sessionId, sequence: 3 }
        ),
        framed(
          {
            type: "final_text_superseded",
            run_id: "run-1",
            state: "retrying",
            message_ids: ["draft-1"]
          },
          { sessionId, sequence: 4 }
        ),
        framed(
          { type: "TEXT_MESSAGE_START", message_id: "draft-2", record: { kind: "unowned" } },
          { sessionId, sequence: 5 }
        ),
        framed(
          {
            type: "final_text_superseded",
            run_id: "run-1",
            state: "replaced",
            message_ids: ["draft-1"]
          },
          { sessionId, sequence: 6 }
        ),
        framed(
          { type: "TEXT_MESSAGE_END", message_id: "draft-2", ...messageEnd("Replaced") },
          { sessionId, sequence: 7 }
        ),
        framed(runFinished("run-1", "turn-1"), { sessionId, sequence: 8 })
      ]
    },
    {
      kind: "events",
      events: [
        framed(runStarted(sessionId, "run-2", "turn-2"), { sessionId, sequence: 9 }),
        framed(
          { type: "input_taken", run_id: "run-2", turn_id: "turn-2" },
          { sessionId, sequence: 10 }
        )
      ]
    }
  ];

  const single = await runMaterializerScenario(sessionId, steps, "single");
  const batched = await runMaterializerScenario(sessionId, steps, "batched");

  expect(batched.inputTakenRunId).toBe("run-2");
  expect(batched.acceptedRunObservation).toEqual({
    sessionId,
    runId: "run-2",
    sequence: 9
  });
  expect(batched).toEqual(single);
});
