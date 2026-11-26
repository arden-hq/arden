import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { chatRoutes } from "@arden-hq/protocol/chat";
import { DAEMON_ACCESS_STATUS } from "@/api/daemonAccess";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

const ORIGINAL_FETCH = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  jest.useRealTimers();
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function installServiceBridge(): void {
  const readyState = {
    status: SERVICE_STATUS.ready,
    revision: 1,
    suspended: false,
    detail: null,
    migration: null
  };
  Reflect.set(window, "ardenDesktop", {
    service: {
      access: async () => ({
        status: DAEMON_ACCESS_STATUS.ready,
        serverUrl: "http://127.0.0.1:41999",
        capability: "test-capability"
      }),
      state: async () => readyState,
      onState: () => () => {}
    }
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

test("10 ticks of useActiveRuns while 3 sessions are active emit 0 getChatHistoryApi calls", async () => {
  installServiceBridge();

  let runsStatusCalls = 0;
  let historyCalls = 0;
  const activeRunsPayload = {
    observed_at: "2026-11-26T15:00:05.000Z",
    total_retained: 3,
    active_runs: [
      {
        run_id: "run-1",
        turn_id: "turn-1",
        session_id: "session-1",
        status: "running",
        created_at: "2026-11-26T15:00:00.000Z",
        updated_at: "2026-11-26T15:00:05.000Z",
        age_seconds: 5,
        idle_seconds: 0,
        message_count: 1,
        pending_injections: 0,
        approvals_pending: 0
      },
      {
        run_id: "run-2",
        turn_id: "turn-2",
        session_id: "session-2",
        status: "running",
        created_at: "2026-11-26T15:00:01.000Z",
        updated_at: "2026-11-26T15:00:05.000Z",
        age_seconds: 4,
        idle_seconds: 0,
        message_count: 1,
        pending_injections: 0,
        approvals_pending: 0
      },
      {
        run_id: "run-3",
        turn_id: "turn-3",
        session_id: "session-3",
        status: "running",
        created_at: "2026-11-26T15:00:02.000Z",
        updated_at: "2026-11-26T15:00:05.000Z",
        age_seconds: 3,
        idle_seconds: 0,
        message_count: 1,
        pending_injections: 0,
        approvals_pending: 0
      }
    ]
  };

  Reflect.set(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = requestUrl(input);
    if (url.pathname === chatRoutes.runsStatus) {
      runsStatusCalls += 1;
      return new Response(JSON.stringify(activeRunsPayload), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    if (url.pathname.includes("/history")) {
      historyCalls += 1;
    }
    return new Response(JSON.stringify({}), {
      status: 404,
      headers: { "content-type": "application/json" }
    });
  });

  const { useStore } = await import("@/stores");
  const { useActiveRuns } = await import("@/features/background-agents/hooks/useActiveRuns");

  useStore.setState({
    connected: true,
    currentSessionId: "session-current",
    running: false,
    activeRunSessionIds: new Set()
  });

  function Harness() {
    useActiveRuns();
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(Harness));
  });

  await act(async () => {
    jest.advanceTimersByTime(0);
    await flushMicrotasks();
  });

  for (let tick = 1; tick < 10; tick += 1) {
    await act(async () => {
      jest.advanceTimersByTime(2_000);
      await flushMicrotasks();
    });
  }

  expect(runsStatusCalls).toBe(10);
  expect(historyCalls).toBe(0);
  expect([...useStore.getState().activeRunSessionIds].sort()).toEqual([
    "session-1",
    "session-2",
    "session-3"
  ]);

  await act(async () => {
    root.unmount();
  });
});
