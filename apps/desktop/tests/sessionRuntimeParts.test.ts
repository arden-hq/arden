import { describe, expect, test } from "bun:test";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { sessionFrameInput } from "@/session-sync/sessionFrameInput";
import { SessionWatchdogs } from "@/session-sync/sessionWatchdogs";
import type { SessionSync } from "@/session-sync/registry";

interface Timer {
  readonly delayMs: number;
  readonly onFire: () => void;
  cancelled: boolean;
}

const reduce = createSessionSyncReducer<string, string>({
  applyEvent: (content) => ({ kind: "applied", content, changed: false })
});

function harness(open: boolean) {
  const sessionId = "s1";
  const closed = createSessionSyncState<string, string>({ sessionId });
  const opened = reduce(closed, { type: "observer_acquired", sessionId, initialMode: "cold" }).state;
  const state = open ? opened : closed;
  const sync: SessionSync<string, string> = {
    sessionId,
    getSnapshot: () => state,
    subscribe: () => () => {},
    dispatch: () => {}
  };
  const scheduled: Timer[] = [];
  const fired: string[] = [];
  const watchdogs = new SessionWatchdogs<string, string, Timer>({
    timers: {
      schedule: ({ delayMs, onFire }) => {
        const timer: Timer = { delayMs, onFire, cancelled: false };
        scheduled.push(timer);
        return timer;
      },
      cancel: ({ timer }) => {
        timer.cancelled = true;
      }
    },
    watchdogMs: 50,
    disposed: () => false,
    transportGeneration: () => state.generation,
    onFire: (slot) => fired.push(slot.sessionId)
  });
  return { scheduled, fired, watchdogs, sync, generation: state.generation };
}

describe("SessionWatchdogs", () => {
  test("arms once per generation and fires into the callback", () => {
    const { scheduled, fired, watchdogs, sync, generation } = harness(true);
    const command = { type: "arm_watchdog", sessionId: "s1", generation } as const;
    watchdogs.arm(command, sync);
    watchdogs.arm(command, sync);
    expect(scheduled).toHaveLength(1);
    scheduled[0]?.onFire();
    expect(fired).toEqual(["s1"]);
    expect(watchdogs.get("s1")).toBeUndefined();
  });

  test("does not arm a closed session and cancels the timer on retire", () => {
    const closed = harness(false);
    closed.watchdogs.arm(
      { type: "arm_watchdog", sessionId: "s1", generation: closed.generation },
      closed.sync
    );
    expect(closed.scheduled).toHaveLength(0);
    const live = harness(true);
    live.watchdogs.arm(
      { type: "arm_watchdog", sessionId: "s1", generation: live.generation },
      live.sync
    );
    live.watchdogs.retireAll();
    expect(live.scheduled[0]?.cancelled).toBe(true);
  });
});

describe("sessionFrameInput", () => {
  const base = { sessionId: "s1", generation: 2 };
  test("maps each transport frame to its sync input", () => {
    expect(sessionFrameInput<string, string>(base, { type: "live", caughtUpThrough: 9 })).toEqual({
      type: "live_received",
      ...base,
      caughtUpThrough: 9
    });
    expect(sessionFrameInput<string, string>(base, { type: "overflow" })).toEqual({
      type: "overflow_received",
      ...base
    });
    expect(
      sessionFrameInput<string, string>(base, { type: "protocol_error", message: "bad" })
    ).toEqual({ type: "protocol_error_received", ...base, message: "bad" });
  });
});
