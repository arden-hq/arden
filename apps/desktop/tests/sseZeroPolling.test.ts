import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { chatRoutes } from "@arden-hq/protocol/chat";
import { inboxRoutes } from "@arden-hq/protocol/inbox";
import { runRoutes } from "@arden-hq/protocol/runs";
import { sessionRoutes } from "@arden-hq/protocol/sessions";
import { limitSettingsRoutes } from "@arden-hq/protocol/settings";
import { DAEMON_ACCESS_STATUS } from "@/api/daemonAccess";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

const ORIGINAL_FETCH = globalThis.fetch;
const EVENTS_PATH = "/automations/events";
const QUESTIONS_PATH = "/chat/questions";
const AUTOMATIONS_PATH = "/automations";
const SPACES_OVERVIEW_PATH = "/spaces/overview";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  Reflect.deleteProperty(window, "ardenDesktop");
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
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  return input instanceof URL ? input : new URL(input.url);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

type SessionRunFixture =
  | { readonly kind: "none" }
  | {
      readonly kind: "active";
      readonly run_id: string;
      readonly turn_id: string;
      readonly status: "running";
    }
  | { readonly kind: "settled"; readonly run_id: string; readonly status: "completed" };

function makePrimarySession(sessionId: string, run: SessionRunFixture) {
  return {
    session_id: sessionId,
    public_ref: `ref-${sessionId}`,
    presentation: { kind: "conversation", role: "topic" },
    name: { kind: "named", name: sessionId },
    started_at: "2026-11-26T15:00:00.000Z",
    last_activity: "2026-11-26T15:00:05.000Z",
    has_unread: false,
    message_count: 1,
    space: { kind: "none" },
    chat_model: { kind: "inherited" },
    session_type: "chat",
    origin_automation: { kind: "none" },
    parent: { kind: "none" },
    run,
    checkpoint_seq: 0,
    latest_event_seq: 1,
    pending_approvals_count: 0,
    pending_connections_count: 0,
    triage: { kind: "none" },
    fork: { kind: "none" },
    thread_source: { kind: "none" },
    origin: "ordinary",
    current_activity: { kind: "idle" },
    summary: { kind: "none" },
    agent_workspace: { kind: "none" }
  };
}

function makeAgentSession(sessionId: string, run: SessionRunFixture) {
  return {
    ...makePrimarySession(sessionId, run),
    presentation: { kind: "execution", label: "Agent", title: sessionId, owner: { kind: "none" } },
    session_type: "agent",
    parent: {
      kind: "agent",
      session_id: "session-2",
      run_id: "run-2",
      parent_turn_id: "turn-2",
      tool_call_id: "call-1",
      step: { kind: "none" }
    }
  };
}

function makeActiveRun(index: number, sessionId: string) {
  return {
    run_id: `run-${index}`,
    turn_id: `turn-${index}`,
    session_id: sessionId,
    status: "running",
    created_at: "2026-11-26T15:00:00.000Z",
    updated_at: "2026-11-26T15:00:05.000Z",
    age_seconds: 5,
    idle_seconds: 0,
    message_count: 1,
    pending_injections: 0,
    approvals_pending: 0
  };
}

function makeQuestion(id: string, prompt: string) {
  return {
    question_id: id,
    run_id: "run-2",
    turn_id: "turn-2",
    session_id: "session-2",
    destination_session_id: "session-2",
    context: {
      origin: { kind: "unrecorded" },
      task: { kind: "none" },
      belongs_to: { kind: "own" }
    },
    content: { prompt, detail: { kind: "none" }, choices: [], multiple: false },
    status: "open",
    resolution: { kind: "unresolved" },
    continuation: { kind: "none" },
    focus_choice: { kind: "none" },
    permission_offer: { kind: "none" },
    contract_proposal: { kind: "none" },
    source_title: { kind: "none" },
    continuity: { kind: "none" },
    created_at: "2026-11-26T15:00:05.000Z",
    timer: { kind: "none" }
  };
}

function makePlanLimits(observedAt: string) {
  return {
    plans: [
      {
        provider: "anthropic",
        plan: { kind: "named", name: "Max" },
        windows: [],
        credits: { kind: "unreported" },
        observed_at: observedAt
      }
    ]
  };
}

function makeInbox(generatedAt: string, question?: ReturnType<typeof makeQuestion>) {
  if (!question) {
    return {
      generated_at: generatedAt,
      count: 0,
      unread_count: 0,
      total_items: 0,
      truncated: false,
      groups: []
    };
  }
  return {
    generated_at: generatedAt,
    count: 1,
    unread_count: 1,
    total_items: 1,
    truncated: false,
    groups: [
      {
        kind: "questions",
        key: "questions",
        title: "Questions",
        count: 1,
        items: [
          {
            source: "question",
            key: `q:${question.question_id}`,
            group_key: "questions",
            at: generatedAt,
            counted: true,
            unread: true,
            read_mark: { kind: "unmarked" },
            question
          }
        ]
      }
    ]
  };
}

test("120s with SSE connected and 3 active runs emits 0 periodic HTTP polls while SSE events update state immediately", async () => {
  installServiceBridge();

  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let seq = 1;
  const pushSse = (payload: Record<string, unknown> & { readonly type: string }) => {
    streamController?.enqueue(
      encoder.encode(`event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`)
    );
  };
  const sendKeepalive = () => {
    seq += 1;
    pushSse({ type: "stream_keepalive", session_id: "global", seq, latest_seq: seq });
  };

  let activeRuns = [
    makeActiveRun(1, "session-1"),
    makeActiveRun(2, "session-2"),
    makeActiveRun(3, "session-3")
  ];
  let inboxBody = makeInbox("2026-11-26T15:00:05.000Z");
  let questionsBody = {
    questions: [makeQuestion("q-1", "Initial question")],
    next: { kind: "end" }
  };
  let planLimitsBody = makePlanLimits("2026-11-26T15:00:05.000Z");
  const limitSettingsBody = {
    arden_limit: { kind: "at", percent: 90 },
    background_limit: { kind: "at", percent: 70 },
    keep_going: { kind: "off" },
    automation_limits: {}
  };
  const sessionsBody = {
    sessions: [
      makePrimarySession("session-1", {
        kind: "active",
        run_id: "run-1",
        turn_id: "turn-1",
        status: "running"
      }),
      makePrimarySession("session-2", {
        kind: "active",
        run_id: "run-2",
        turn_id: "turn-2",
        status: "running"
      }),
      makePrimarySession("session-3", {
        kind: "active",
        run_id: "run-3",
        turn_id: "turn-3",
        status: "running"
      })
    ],
    next: { kind: "end" }
  };

  const counts = { runsStatus: 0, inbox: 0, questions: 0, planLimits: 0, limitSettings: 0 };

  Reflect.set(globalThis, "fetch", async (input: string | URL | Request) => {
    const { pathname } = requestUrl(input);
    if (pathname === EVENTS_PATH) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      });
    }
    if (pathname === chatRoutes.runsStatus) {
      counts.runsStatus += 1;
      return jsonResponse({
        observed_at: "2026-11-26T15:00:05.000Z",
        total_retained: activeRuns.length,
        active_runs: activeRuns
      });
    }
    if (pathname === inboxRoutes.view) {
      counts.inbox += 1;
      return jsonResponse(inboxBody);
    }
    if (pathname === QUESTIONS_PATH) {
      counts.questions += 1;
      return jsonResponse(questionsBody);
    }
    if (pathname === runRoutes.planLimits) {
      counts.planLimits += 1;
      return jsonResponse(planLimitsBody);
    }
    if (pathname === limitSettingsRoutes.settings) {
      counts.limitSettings += 1;
      return jsonResponse(limitSettingsBody);
    }
    if (pathname === sessionRoutes.collection) return jsonResponse(sessionsBody);
    if (pathname === AUTOMATIONS_PATH) return jsonResponse({ tasks: [] });
    if (pathname === SPACES_OVERVIEW_PATH) {
      return jsonResponse({
        spaces: [],
        loose: { open_tasks: 0, unread_chats: 0, running_chats: 0 }
      });
    }
    return jsonResponse({}, 200);
  });

  const { useStore } = await import("@/stores");
  const { usePlanLimitsStore } = await import("@/stores/plan-limits");
  const { useQuestionScope, useQuestionStore } = await import("@/stores/questions");
  const { questionOptions } = await import("@/api/questions");
  const { useAutomationEvents } = await import("@/features/automations/hooks/useAutomationEvents");

  useStore.setState({
    connected: true,
    currentSessionId: "session-current",
    running: false,
    sessions: [],
    activeRunSessionIds: new Set()
  });

  const allQuestions = questionOptions({});
  function Harness() {
    useAutomationEvents();
    useQuestionScope(allQuestions);
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(Harness));
  });
  await act(async () => {
    jest.advanceTimersByTime(50);
    await flushMicrotasks();
  });

  expect(useStore.getState().automationStream.phase).toBe("connected");
  expect([...useStore.getState().activeRunSessionIds].sort()).toEqual([
    "session-1",
    "session-2",
    "session-3"
  ]);
  expect(useStore.getState().inbox.phase).toBe("ready");
  expect(usePlanLimitsStore.getState().report?.plans[0]?.observed_at).toBe(
    "2026-11-26T15:00:05.000Z"
  );
  expect(useQuestionStore.getState().records.has("q-1")).toBe(true);

  const baseline = { ...counts };
  for (let step = 0; step < 12; step += 1) {
    await act(async () => {
      sendKeepalive();
      await flushMicrotasks();
      jest.advanceTimersByTime(10_000);
      await flushMicrotasks();
    });
  }

  expect(useStore.getState().automationStream.phase).toBe("connected");
  expect(counts.runsStatus - baseline.runsStatus).toBe(0);
  expect(counts.inbox - baseline.inbox).toBe(0);
  expect(counts.questions - baseline.questions).toBe(0);
  expect(counts.planLimits - baseline.planLimits).toBe(0);
  expect(counts.limitSettings - baseline.limitSettings).toBe(0);

  const q2 = makeQuestion("q-2", "Updated via SSE");
  inboxBody = makeInbox("2026-11-26T15:02:10.000Z", q2);
  planLimitsBody = makePlanLimits("2026-11-26T15:02:10.000Z");
  questionsBody = { questions: [q2], next: { kind: "end" } };

  await act(async () => {
    seq += 1;
    pushSse({
      type: "session_activity",
      seq,
      timestamp: 1_764_169_330_000,
      replay: false,
      session: makePrimarySession("session-4", {
        kind: "active",
        run_id: "run-4",
        turn_id: "turn-4",
        status: "running"
      })
    });
    seq += 1;
    pushSse({
      type: "session_activity",
      seq,
      timestamp: 1_764_169_330_000,
      replay: false,
      session: makePrimarySession("session-1", {
        kind: "settled",
        run_id: "run-1",
        status: "completed"
      })
    });
    seq += 1;
    pushSse({
      type: "question_changed",
      seq,
      timestamp: 1_764_169_330_000,
      replay: false,
      session_id: "session-2",
      question_id: "q-2",
      run_id: "run-2",
      task: { kind: "none" }
    });
    await flushMicrotasks();
    jest.advanceTimersByTime(250);
    await flushMicrotasks();
  });

  expect([...useStore.getState().activeRunSessionIds].sort()).toEqual([
    "session-2",
    "session-3",
    "session-4"
  ]);
  expect(useStore.getState().inbox.view?.count).toBe(1);
  expect(useQuestionStore.getState().records.has("q-2")).toBe(true);
  expect(usePlanLimitsStore.getState().report?.plans[0]?.observed_at).toBe(
    "2026-11-26T15:02:10.000Z"
  );

  planLimitsBody = makePlanLimits("2026-11-26T15:02:30.000Z");
  activeRuns = [
    makeActiveRun(2, "session-2"),
    makeActiveRun(3, "session-3"),
    makeActiveRun(4, "session-4"),
    makeActiveRun(5, "agent-1")
  ];

  await act(async () => {
    sendKeepalive();
    await flushMicrotasks();
    jest.advanceTimersByTime(10_000);
    await flushMicrotasks();
    sendKeepalive();
    await flushMicrotasks();
    jest.advanceTimersByTime(6_000);
    await flushMicrotasks();
    seq += 1;
    pushSse({
      type: "automation_finished",
      seq,
      timestamp: 1_764_169_350_000,
      replay: false,
      task_id: "auto-1",
      outcome: "completed",
      run_chat: { kind: "none" }
    });
    seq += 1;
    pushSse({
      type: "session_activity",
      seq,
      timestamp: 1_764_169_350_000,
      replay: false,
      session: makeAgentSession("agent-1", {
        kind: "active",
        run_id: "run-5",
        turn_id: "turn-5",
        status: "running"
      })
    });
    await flushMicrotasks();
    jest.advanceTimersByTime(250);
    await flushMicrotasks();
  });

  expect(usePlanLimitsStore.getState().report?.plans[0]?.observed_at).toBe(
    "2026-11-26T15:02:30.000Z"
  );
  expect([...useStore.getState().activeRunSessionIds].sort()).toEqual([
    "agent-1",
    "session-2",
    "session-3",
    "session-4"
  ]);

  await act(async () => {
    root.unmount();
  });
});
