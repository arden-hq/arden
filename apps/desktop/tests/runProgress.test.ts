import { describe, expect, test } from "bun:test";
import { ACTIVITY_TEXT, SESSION_ACTIVITY } from "@arden-hq/protocol/sessions";
import { conversationActivity } from "@/domain/run/conversationActivity";
import type { BackgroundAgent } from "@/stores/activity-types";
import { runActivityOf } from "@/stores/background-agent-domain";
import type { RunProgress } from "@arden-hq/protocol/runs";
import { createRunProgressStore } from "@/stores/run-progress";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function counted() {
  let reads = 0;
  return {
    reads: () => reads,
    read: async (runId: string): Promise<RunProgress> => {
      reads += 1;
      return {
        run_id: runId,
        session_id: "chat",
        status: "running",
        started_at: "2026-11-17T10:00:00.000Z",
        through_sequence: reads,
        trace_removed: false,
        purpose: { kind: "none" },
        active_tools: []
      };
    }
  };
}

describe("run progress checks", () => {
  test("a push reloads the run within about 100ms, and emits no blind periodic polls when idle", async () => {
    const source = counted();
    const store = createRunProgressStore({
      read: source.read,
      visible: () => true
    });
    const leave = store.subscribe("run", () => {});
    await wait(30);
    expect(source.reads()).toBe(1);
    await wait(250);
    expect(source.reads()).toBe(1);
    store.invalidate({ kind: "run", runId: "run" });
    await wait(180);
    expect(source.reads()).toBe(2);
    await wait(250);
    expect(source.reads()).toBe(2);
    leave();
  });

  test("a push for another run leaves this run alone and visibility restore reloads", async () => {
    let isVisible = true;
    const source = counted();
    const store = createRunProgressStore({
      read: source.read,
      visible: () => isVisible
    });
    const leave = store.subscribe("run", () => {});
    await wait(30);
    store.invalidate({ kind: "run", runId: "another" });
    await wait(180);
    expect(source.reads()).toBe(1);
    isVisible = false;
    store.visibilityChanged();
    isVisible = true;
    store.visibilityChanged();
    await wait(30);
    expect(source.reads()).toBe(2);
    leave();
  });
});

test("hydrated session activity keeps unfinished tool calls active", () => {
  const activity = runActivityOf({
    kind: SESSION_ACTIVITY.running,
    run_id: "run",
    sequence: 4,
    purpose: { kind: ACTIVITY_TEXT.unstated },
    run_purpose: { kind: ACTIVITY_TEXT.unstated },
    operations: [{ id: "command-1", text: { kind: ACTIVITY_TEXT.stated, text: "Running a command" } }]
  });
  expect(activity?.active_tool_call_ids).toEqual(["command-1"]);
});

test("conversationActivity surfaces leaf child purpose and prioritizes blocked children over running siblings", () => {
  const agent = (
    taskId: string,
    sessionId: string,
    activeRunId: string,
    purpose: string,
    status: BackgroundAgent["status"] = "running"
  ): BackgroundAgent => ({
    taskId,
    sessionId,
    childSessionId: taskId,
    activeRunId,
    latestRunId: activeRunId,
    latestEventSequence: 1,
    currentActivity: {
      run_id: activeRunId,
      sequence: 5,
      description: purpose,
      purpose,
      run_purpose: purpose,
      operations: [],
      active_tool_call_ids: []
    },
    spaceId: null,
    agentRef: null,
    command: "Helper",
    status,
    parentToolCallId: null,
    parentStepToolCallId: null,
    parentRunId: null,
    parentTurnId: null,
    createdAt: 1,
    updatedAt: 1
  });
  const base = {
    sessions: [],
    running: false,
    currentSessionId: "task",
    currentRunId: null,
    acceptedRunObservation: null
  };
  const worker = agent("worker", "task", "worker-run", "Reviewing acknowledgments");
  const researcher = agent("research", "worker", "research-run", "Checking Gmail");
  const blocked = agent("approver", "task", "approver-run", "Sending reply", "waiting");

  expect(
    conversationActivity({
      state: {
        ...base,
        backgroundAgents: { rows: { "task:worker": worker, "worker:research": researcher } }
      },
      sessionId: "task",
      runId: "task-run"
    })
  ).toEqual({
    kind: "delegated",
    childSessionId: "research",
    runId: "research-run",
    purpose: "Checking Gmail",
    hasSnapshot: true,
    fallbackPurpose: null,
    delegated: "running"
  });
  expect(
    conversationActivity({
      state: {
        ...base,
        backgroundAgents: { rows: { "task:worker": worker, "task:approver": blocked } }
      },
      sessionId: "task",
      runId: "task-run"
    })
  ).toEqual({
    kind: "delegated",
    childSessionId: "approver",
    runId: "approver-run",
    purpose: "Sending reply",
    hasSnapshot: true,
    fallbackPurpose: null,
    delegated: "waiting"
  });
});
