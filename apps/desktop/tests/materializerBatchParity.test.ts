import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  PROVIDER_COST,
  type ApprovalNeededEvent,
  type FramedChatProjectionEvent
} from "@arden-hq/protocol";
import { CONTEXT_SIZE, messageEnd, RUN_USAGE } from "@arden-hq/protocol/chat";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import type { ServerEventEffect } from "@/stores/chat-stream";
import { approvalAddress } from "@/stores/decision-receipts";
import { LIVE_WORK_TAIL_ITEMS } from "@/stores/live-transcript";
import { UI_ROLE } from "@/stores/message-types";
import { getState, setState } from "@/stores";
import {
  applySessionDocumentEvents,
  createSessionDocument,
  createSessionStreamEvent
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import {
  configureServerEffectRunner,
  materializeSessionSyncTransition
} from "@/session-sync/materializer";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import {
  framed,
  idleHistory,
  runFinished,
  runStarted,
  toolResulted,
  toolStarted
} from "./chatEventFixtures";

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

  const dispatchEvents = (rawEvents: readonly FramedChatProjectionEvent[]) => {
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
      if (delivery === "single") {
        for (const event of step.events) dispatchEvents([event]);
      } else {
        dispatchEvents(step.events);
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
      usage: current.usage,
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

test("materializer keeps retry redraws at their event boundary for replaced + metered RUN_FINISHED and show_tour", async () => {
  const sessionId = "mat-retry-metered-tour";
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
        framed(toolStarted("tour-1", "show_tour"), { sessionId, sequence: 6 }),
        framed(
          {
            type: "TOOL_CALL_ARGS",
            tool_call_id: "tour-1",
            execution: "runtime",
            delta: '{"step":"welcome"}'
          },
          { sessionId, sequence: 7 }
        ),
        framed(
          {
            type: "final_text_superseded",
            run_id: "run-1",
            state: "replaced",
            message_ids: ["draft-1"]
          },
          { sessionId, sequence: 8 }
        ),
        framed(toolResulted("tour-1", "show_tour", "ok"), { sessionId, sequence: 9 }),
        framed(
          { type: "TEXT_MESSAGE_END", message_id: "draft-2", ...messageEnd("Replaced") },
          { sessionId, sequence: 10 }
        ),
        framed(
          {
            type: "RUN_FINISHED",
            run_id: "run-1",
            turn_id: "turn-1",
            usage: {
              kind: RUN_USAGE.metered,
              usage: {
                prompt: 100,
                completion: 25,
                total: 125,
                cache_read: 0,
                cache_write: 0,
                cost: { kind: PROVIDER_COST.unreported }
              }
            },
            context: { kind: CONTEXT_SIZE.measured, input_tokens: 100 },
            message_count: 3
          },
          { sessionId, sequence: 11 }
        )
      ]
    }
  ];

  const single = await runMaterializerScenario(sessionId, steps, "single");
  const batched = await runMaterializerScenario(sessionId, steps, "batched");

  expect(batched.usage.contextInputTokens).toBe(100);
  expect(batched.usage.messageCount).toBe(3);
  expect(batched.effects).toContainEqual({
    type: "desktop_tool",
    app: "tour",
    toolCallId: "tour-1",
    sessionId,
    arguments: '{"step":"welcome"}'
  });
  expect(batched).toEqual(single);
});

test("materializer tracks per-event run state on the fast path for [RUN_FINISHED(old), RUN_STARTED(new)]", async () => {
  const sessionId = "mat-fast-path-run-boundary";
  const steps: MaterializerStep[] = [
    {
      kind: "events",
      events: [
        framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 }),
        framed(
          { type: "TEXT_MESSAGE_START", message_id: "m-1", record: { kind: "unowned" } },
          { sessionId, sequence: 2 }
        )
      ]
    },
    {
      kind: "events",
      events: [
        framed(
          { type: "TEXT_MESSAGE_END", message_id: "m-1", ...messageEnd("First run done") },
          { sessionId, sequence: 20 }
        ),
        framed(runFinished("run-1", "turn-1"), { sessionId, sequence: 21 }),
        framed(runStarted(sessionId, "run-2", "turn-2"), { sessionId, sequence: 22 })
      ]
    }
  ];

  const single = await runMaterializerScenario(sessionId, steps, "single");
  const batched = await runMaterializerScenario(sessionId, steps, "batched");

  expect(batched.acceptedRunObservation).toEqual({
    sessionId,
    runId: "run-2",
    sequence: 22
  });
  const rows = selectAgentActivityRows({
    backgroundAgents: {
      rows: {
        "parent:task-1": {
          sessionId: "parent",
          taskId: "task-1",
          childSessionId: sessionId,
          command: "Subagent",
          status: "completed",
          activeRunId: null,
          latestRunId: "run-1",
          latestEventSequence: 21,
          spaceId: null,
          agentRef: null,
          parentToolCallId: null,
          parentStepToolCallId: null,
          parentRunId: null,
          parentTurnId: null,
          currentActivity: null,
          createdAt: 1,
          updatedAt: 21
        }
      }
    },
    running: batched.running,
    currentSessionId: sessionId,
    currentRunId: batched.currentRunId,
    acceptedRunObservation: batched.acceptedRunObservation
  });
  expect(rows["parent:task-1"]?.status).toBe("running");
  expect(rows["parent:task-1"]?.activeRunId).toBe("run-2");
  expect(batched).toEqual(single);
});

test("materializer trims live work during a batched tool burst ending with RUN_FINISHED identically to single-event delivery", async () => {
  const sessionId = "mat-tool-burst-finish";
  const burstCount = LIVE_WORK_TAIL_ITEMS + 1;
  const steps: MaterializerStep[] = [
    {
      kind: "events",
      events: [framed(runStarted(sessionId, "run-1", "turn-1"), { sessionId, sequence: 1 })]
    },
    {
      kind: "events",
      events: [
        ...Array.from({ length: burstCount }, (_, i) =>
          framed(toolStarted(`tool-${i}`, "exec_command"), { sessionId, sequence: i + 2 })
        ),
        framed(runFinished("run-1", "turn-1"), { sessionId, sequence: burstCount + 2 })
      ]
    }
  ];

  const single = await runMaterializerScenario(sessionId, steps, "single");
  const batched = await runMaterializerScenario(sessionId, steps, "batched");

  const activity = batched.messages.find((m) => m?.role === UI_ROLE.activity);
  if (activity?.role !== UI_ROLE.activity) throw new Error("expected activity row");
  expect(activity.activity.items).toHaveLength(LIVE_WORK_TAIL_ITEMS);
  expect(batched).toEqual(single);
});
