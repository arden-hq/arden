import { describe, expect, test } from "bun:test";
import type { RunProgress } from "@arden-hq/protocol/runs";
import { createRunProgressStore, RUN_PROGRESS_TARGET } from "@/stores/run-progress";

const SLOW_MS = 300;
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
        active_tools: []
      };
    }
  };
}

describe("run progress checks", () => {
  test("a push reloads the run within about 100ms, not at the slow interval", async () => {
    const source = counted();
    const store = createRunProgressStore({
      read: source.read,
      visible: () => true,
      intervalMs: SLOW_MS
    });
    const leave = store.subscribe("run", () => {}, null);
    await wait(30);
    expect(source.reads()).toBe(1);
    store.invalidate({ kind: RUN_PROGRESS_TARGET.run, runId: "run" });
    await wait(180);
    expect(source.reads()).toBe(2);
    leave();
  });

  test("a push for another run leaves this run alone", async () => {
    const source = counted();
    const store = createRunProgressStore({
      read: source.read,
      visible: () => true,
      intervalMs: SLOW_MS
    });
    const leave = store.subscribe("run", () => {}, null);
    await wait(30);
    store.invalidate({ kind: RUN_PROGRESS_TARGET.run, runId: "another" });
    await wait(180);
    expect(source.reads()).toBe(1);
    leave();
  });
});
