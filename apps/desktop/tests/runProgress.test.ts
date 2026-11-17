import { describe, expect, test } from "bun:test";
import type { RunProgress } from "@arden-hq/protocol/runs";
import { createRunProgressStore } from "@/stores/run-progress";

const SLOW_MS = 300;
const WATCH_MS = 30;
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
  test("a run nobody watches is read once, then at the slow interval", async () => {
    const source = counted();
    const store = createRunProgressStore({ read: source.read, intervalMs: SLOW_MS });
    const leave = store.subscribe("run", () => {});
    await wait(150);
    expect(source.reads()).toBe(1);
    leave();
  });

  test("a watcher reads the run at its short interval while the others stay slow", async () => {
    const source = counted();
    const store = createRunProgressStore({ read: source.read, intervalMs: SLOW_MS });
    const leaveSlow = store.subscribe("run", () => {});
    await wait(20);
    const leaveWatch = store.subscribe("run", () => {}, { intervalMs: WATCH_MS });
    await wait(250);
    expect(source.reads()).toBeGreaterThanOrEqual(5);
    leaveWatch();
    leaveSlow();
  });

  test("the slow interval returns when the watcher leaves", async () => {
    const source = counted();
    const store = createRunProgressStore({ read: source.read, intervalMs: SLOW_MS });
    const leaveSlow = store.subscribe("run", () => {});
    const leaveWatch = store.subscribe("run", () => {}, { intervalMs: WATCH_MS });
    await wait(150);
    leaveWatch();
    // One check may already be due; after it the run waits for the slow interval again.
    await wait(60);
    const settled = source.reads();
    await wait(150);
    expect(source.reads()).toBe(settled);
    leaveSlow();
  });

  test("a push reloads the run within about 100ms, not at the slow interval", async () => {
    const source = counted();
    const store = createRunProgressStore({ read: source.read, intervalMs: SLOW_MS });
    const leave = store.subscribe("run", () => {});
    await wait(30);
    expect(source.reads()).toBe(1);
    store.invalidate({ runId: "run" });
    await wait(180);
    expect(source.reads()).toBe(2);
    leave();
  });

  test("a push for another run leaves this run alone", async () => {
    const source = counted();
    const store = createRunProgressStore({ read: source.read, intervalMs: SLOW_MS });
    const leave = store.subscribe("run", () => {});
    await wait(30);
    store.invalidate({ runId: "another" });
    await wait(180);
    expect(source.reads()).toBe(1);
    leave();
  });
});
