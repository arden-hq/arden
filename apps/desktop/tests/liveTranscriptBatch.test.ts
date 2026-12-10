import { expect, test } from "bun:test";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { messageEnd, RUNTIME_RUN } from "@arden-hq/protocol/chat";
import {
  activityItemOf,
  patchActivityItemDelta,
  withMergedActivityItem
} from "@/stores/activity-item";
import {
  applyLiveTranscriptEvent,
  applyLiveTranscriptEvents,
  liveTranscriptFromHistory
} from "@/stores/live-transcript";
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

test("applyLiveTranscriptEvents preserves caller immutability and clones each collection at most once without linear scans", () => {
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

  let findIndexCalls = 0;
  let findCalls = 0;
  let sliceCalls = 0;
  const originalFindIndex = Array.prototype.findIndex;
  const originalFind = Array.prototype.find;
  const originalSlice = Array.prototype.slice;
  Array.prototype.findIndex = function findIndexSpy(
    ...args: Parameters<typeof Array.prototype.findIndex>
  ) {
    if (this === initialItems || this.length === 20) findIndexCalls += 1;
    return originalFindIndex.apply(this, args);
  };
  Array.prototype.find = function findSpy(...args: Parameters<typeof Array.prototype.find>) {
    if (this === initialItems || this.length === 20) findCalls += 1;
    return originalFind.apply(this, args);
  };
  Array.prototype.slice = function sliceSpy(...args: Parameters<typeof Array.prototype.slice>) {
    if (this === initialItems || this.length === 20) sliceCalls += 1;
    return originalSlice.apply(this, args);
  };

  let mapCopiesOfMessages = 0;
  const originalMap = globalThis.Map;
  const CountingMap = new Proxy(originalMap, {
    construct(target, argArray, newTarget) {
      if (argArray[0] instanceof originalMap && argArray[0].size >= 40) mapCopiesOfMessages += 1;
      return Reflect.construct(target, argArray, newTarget);
    }
  });
  globalThis.Map = CountingMap;

  try {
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

    expect(mapCopiesOfMessages).toBe(1);
    expect(sliceCalls).toBe(1);
    expect(findIndexCalls).toBe(0);
    expect(findCalls).toBe(0);

    expect(initial.messages).toBe(initialMessages);
    expect(initial.pendingToolCalls).toBe(initialPendingToolCalls);
    expect(initial.messages.size).toBe(initialMessagesSnapshot.size);
    for (const [id, row] of initialMessagesSnapshot) {
      expect(initial.messages.get(id)).toBe(row);
    }
    expect(initialItems).toEqual(initialItemsSnapshot);
    expect(initialItems[0]?.liveOutput).toBeNull();

    let sequential = initial;
    for (const event of events) sequential = applyLiveTranscriptEvent(sequential, event).state;
    expect(batchStep.state.messages.get("act-main")).toEqual(sequential.messages.get("act-main"));
  } finally {
    Array.prototype.findIndex = originalFindIndex;
    Array.prototype.find = originalFind;
    Array.prototype.slice = originalSlice;
    globalThis.Map = originalMap;
  }
});

test("applyTranscriptEvents batches store updates with one Map clone and zero item findIndex scans", () => {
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

  let findIndexCalls = 0;
  let mapClones = 0;
  const originalFindIndex = Array.prototype.findIndex;
  const originalMap = globalThis.Map;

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

    Array.prototype.findIndex = function findIndexSpy(
      ...args: Parameters<typeof Array.prototype.findIndex>
    ) {
      if (this.length === 15) findIndexCalls += 1;
      return originalFindIndex.apply(this, args);
    };
    globalThis.Map = new Proxy(originalMap, {
      construct(target, argArray, newTarget) {
        if (argArray[0] instanceof originalMap && argArray[0].size >= 30) mapClones += 1;
        return Reflect.construct(target, argArray, newTarget);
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

    expect(mapClones).toBe(1);
    expect(findIndexCalls).toBe(0);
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
    Array.prototype.findIndex = originalFindIndex;
    globalThis.Map = originalMap;
    setState(saved, true);
  }
});

test("createSessionDocument replays activeEvents identically to sequential applySessionDocumentEvent without cloning the history messages Map", () => {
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

  let mapCopiesOfHistory = 0;
  const originalMap = globalThis.Map;
  globalThis.Map = new Proxy(originalMap, {
    construct(target, argArray, newTarget) {
      if (argArray[0] instanceof originalMap && argArray[0].size >= 25) mapCopiesOfHistory += 1;
      return Reflect.construct(target, argArray, newTarget);
    }
  });

  let batchDoc;
  try {
    batchDoc = createSessionDocument({ history, activeEvents });
  } finally {
    globalThis.Map = originalMap;
  }

  expect(mapCopiesOfHistory).toBe(1);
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
  let singleCalls = 0;
  const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
    applyEvent: (content, event) => {
      singleCalls += 1;
      return applySessionDocumentEvent(content, event);
    },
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
  expect(singleCalls).toBe(0);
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
  expect(singleCalls).toBe(0);
  expect(state.appliedSequence).toBe(6);

  let dataCallback: ((payload: { connectionId: string; events?: ReadonlyArray<unknown> }) => void) | undefined;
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
