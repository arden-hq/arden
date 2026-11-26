import { describe, expect, test } from "bun:test";
import { ACTIVITY_TEXT, SESSION_ACTIVITY } from "@arden-hq/protocol/sessions";
import { runActivityOf } from "@/stores/background-agent-domain";
import type { RunProgress } from "@arden-hq/protocol/runs";
import { createRunProgressStore, RUN_PROGRESS_TARGET } from "@/stores/run-progress";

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
    store.invalidate({ kind: RUN_PROGRESS_TARGET.run, runId: "run" });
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
    store.invalidate({ kind: RUN_PROGRESS_TARGET.run, runId: "another" });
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
