import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { blankSessionView, putSessionCache } from "@/stores/session-cache";
import { selectCurrentSessionRunning, selectIsSessionRunning } from "@/stores/run-lifecycle";

describe("canonical session running selectors", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://localhost" });
  });
  afterAll(async () => {
    await GlobalRegistrator.unregister();
  });

  test("selectIsSessionRunning uses state.running for currentSessionId and activeRunSessionIds for other sessions", () => {
    const state = {
      currentSessionId: "current",
      running: true,
      activeRunSessionIds: new Set(["other-running"])
    };

    expect(selectIsSessionRunning(state, "current")).toBe(true);
    expect(selectCurrentSessionRunning(state)).toBe(true);
    expect(selectIsSessionRunning(state, "other-running")).toBe(true);
    expect(selectIsSessionRunning(state, "other-idle")).toBe(false);
    expect(selectIsSessionRunning(state, null)).toBe(false);
    expect(selectIsSessionRunning(state, undefined)).toBe(false);

    const stoppedCurrent = {
      currentSessionId: "current",
      running: false,
      activeRunSessionIds: new Set(["current", "other-running"])
    };
    expect(selectIsSessionRunning(stoppedCurrent, "current")).toBe(false);
    expect(selectCurrentSessionRunning(stoppedCurrent)).toBe(false);
    expect(selectIsSessionRunning(stoppedCurrent, "other-running")).toBe(true);
  });

  test("selectWorkingSessionIds follows the canonical running rule for currentSessionId", async () => {
    const { useStore } = await import("@/stores");
    const { selectWorkingSessionIds } = await import("@/stores/session-sets");

    useStore.setState({
      currentSessionId: "current",
      running: true,
      activeRunSessionIds: new Set(["background"]),
      backgroundAgents: { ...useStore.getState().backgroundAgents, rows: {} }
    });
    expect([...selectWorkingSessionIds(useStore.getState())].sort()).toEqual([
      "background",
      "current"
    ]);

    useStore.setState({
      currentSessionId: "current",
      running: false,
      activeRunSessionIds: new Set(["current", "background"])
    });
    expect([...selectWorkingSessionIds(useStore.getState())]).toEqual(["background"]);
  });

  test("putSessionCache evicts based on selectIsSessionRunning instead of stale entry.running", () => {
    const cache = new Map<string, ReturnType<typeof blankSessionView>>();
    const staleRunningEntry = { ...blankSessionView(), running: true };
    cache.set("finished-bg", staleRunningEntry);
    for (let index = 0; index < 11; index += 1) {
      cache.set(`idle-${index}`, blankSessionView());
    }
    cache.set("active-bg", { ...blankSessionView(), running: false });

    putSessionCache(
      cache,
      "newest",
      blankSessionView(),
      {
        currentSessionId: "current",
        running: false,
        activeRunSessionIds: new Set(["active-bg"])
      },
      ["current"]
    );

    expect(cache.has("finished-bg")).toBe(false);
    expect(cache.has("active-bg")).toBe(true);
    expect(cache.has("newest")).toBe(true);
  });
});
