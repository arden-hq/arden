import type { TurnToolCallCount } from "@arden-hq/protocol/chat";
import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/message-types";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  peekHelpers,
  stepState,
  type StepState,
} from "@/domain/work/workPeek";
import type { ActivityItem, BackgroundAgent } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import { UNKNOWN_AUTHORITY } from "@/stores/work-authority";
import { activityItemOf } from "@/stores/activity-item";
import {
  activityRow,
  assistantRow,
  turnMeta,
  userRow
} from "@/stores/ui-message";

const ANSWER_REPLY_ID = "answer";


const call = (
  fields: Partial<ActivityItem> & { id: string },
): ActivityItem =>
  activityItemOf({
    kind: "read_file",
    target: "",
    semanticKind: null,
    ...fields,
  });

const helper = (
  fields: Partial<BackgroundAgent> & { taskId: string },
): BackgroundAgent => ({
  currentActivity: null,
  activeRunId: null,
  latestRunId: null,
  latestEventSequence: null,
  spaceId: null,
  agentRef: null,
  childSessionId: fields.taskId,
  parentToolCallId: null,
  parentStepToolCallId: null,
  parentRunId: null,
  parentTurnId: null,
  sessionId: "chat",
  command: "reader",
  status: "running",
  createdAt: 1,
  updatedAt: 1,
  ...fields,
});

describe("stepState", () => {
  test.each<[string, Partial<ActivityItem>, StepState]>([
    ["running", { status: "ongoing" }, "running"],
    ["no result yet", {}, "running"],
    ["done", { status: "executed", result: "ok" }, "done"],
    ["flagged error", { status: "executed", error: true }, "failed"],
    ["marked waiting", { status: "ongoing", waiting: true }, "waiting"],
    [
      "an ask call that is open",
      { status: "ongoing", kind: "ask_user" },
      "waiting",
    ],
    [
      "an ask call that was answered",
      { status: "executed", kind: "ask_user" },
      "done",
    ],
    ["error wins over ongoing", { status: "ongoing", error: true }, "failed"],
  ])("%s", (_name, fields, expected) => {
    expect(stepState(call({ id: "a", ...fields }))).toBe(expected);
  });
});

describe("peekHelpers", () => {
  const rows = (...agents: BackgroundAgent[]) =>
    Object.fromEntries(
      agents.map((agent) => [`${agent.sessionId}:${agent.taskId}`, agent]),
    );
  const names = (agents: readonly BackgroundAgent[]) =>
    agents.map((agent) => agent.taskId);

  test("the newest turn shows every active helper under the chat, nested ones included", () => {
    const result = peekHelpers({
      rows: rows(
        helper({ taskId: "a", childSessionId: "ca" }),
        helper({
          taskId: "b",
          sessionId: "ca",
          childSessionId: "cb",
          createdAt: 2,
        }),
        helper({
          taskId: "other",
          sessionId: "elsewhere",
          childSessionId: "co",
        }),
      ),
      sessionId: "chat",
      spawnedChildIds: ["ca"],
      latestTurn: true,
    });
    expect(names(result.working)).toEqual(["a", "b"]);
    expect(result.finished).toEqual([]);
  });

  test("an older turn shows only the helpers it spawned, working or finished, newest first", () => {
    const result = peekHelpers({
      rows: rows(
        helper({ taskId: "now", childSessionId: "c1" }),
        helper({ taskId: "unrelated", childSessionId: "c9" }),
        helper({
          taskId: "old",
          childSessionId: "c2",
          status: "completed",
          updatedAt: 5,
        }),
        helper({
          taskId: "newer",
          childSessionId: "c3",
          status: "failed",
          updatedAt: 9,
        }),
      ),
      sessionId: "chat",
      spawnedChildIds: ["c1", "c2", "c3"],
      latestTurn: false,
    });
    expect(names(result.working)).toEqual(["now"]);
    expect(names(result.finished)).toEqual(["newer", "old"]);
  });

  test("a helper working again is not also listed as finished", () => {
    const result = peekHelpers({
      rows: rows(
        helper({ taskId: "first", childSessionId: "c1", status: "completed" }),
        helper({ taskId: "again", childSessionId: "c1", status: "running" }),
      ),
      sessionId: "chat",
      spawnedChildIds: ["c1"],
      latestTurn: true,
    });
    expect(names(result.working)).toEqual(["again"]);
    expect(result.finished).toEqual([]);
  });
});

describe("what a peek covers", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://localhost" });
  });
  afterAll(async () => {
    await GlobalRegistrator.unregister();
  });

  const activity = (
    id: string,
    turnId: string,
    sourceIndex: number,
    ...items: ActivityItem[]
  ): UiMessage =>
    activityRow({
      id,
      turnId,
      sourceIndex,
      content: "",
      activity: { items, label: "Called", done: true },
    });
  const says = (
    id: string,
    turnId: string,
    sourceIndex: number,
    at: number,
  ): UiMessage =>
    assistantRow({
      id,
      turnId,
      sourceIndex,
      content: `reply ${id}`,
      turn: turnMeta({ startedAt: at, endedAt: at, durationMs: null }),
    });
  const meta = (
    id: string,
    sourceIndex: number,
    startedAt: number,
    endedAt: number | null,
  ): UiMessage =>
    userRow({
      id,
      turnId: id,
      sourceIndex,
      sender: {
        from: { source: INTERACTION_SOURCE.harness, id: "notice", name: { kind: "unnamed" } },
        to: { kind: "unaddressed" },
        preview: { kind: "unpreviewed" },
        caused_by: { kind: "untraced" },
        kind: "event"
      },
      content: "",
      turn: turnMeta({
        startedAt,
        endedAt,
        durationMs: endedAt === null ? null : endedAt - startedAt,
      }),
    });

  const request = (): UiMessage[] => [
    userRow({
      id: "a",
      turnId: "a",
      sourceIndex: 10,
      content: "research this",
      turn: turnMeta({ startedAt: 1_000, endedAt: 3_000, durationMs: 2_000 }),
    }),
    activity("a-work-1", "a", 11, call({ id: "step-1" })),
    says("reply-1", "a", 12, 1_500),
    activity("a-work-2", "a", 13, call({ id: "step-2" })),
    says("reply-2", "a", 14, 3_000),
    meta("b", 20, 5_000, 6_000),
    activity("b-work", "b", 21, call({ id: "step-3" })),
    meta("c", 30, 8_000, 9_000),
    says("answer", "c", 31, 9_000),
  ];
  const load = async (rows: UiMessage[], more: Record<string, unknown> = {}) => {
    const { useStore } = await import("@/stores");
    useStore.setState({
      messages: new Map(rows.map((row) => [row.id, row] as const)),
      order: rows.map((row) => row.id),
      currentSessionId: "chat",
      running: false,
      currentTurnId: null,
      turnWork: new Map(),
      backgroundAgents: { ...useStore.getState().backgroundAgents, rows: {} },
      ...more,
    });
    return useStore.getState();
  };
  const ids = (items: readonly ActivityItem[]) => items.map((item) => item.id);

  test("a reply's peek holds the work since the reply before it, across runs, and nothing twice", async () => {
    const { selectTurnSteps, selectPeekTurn, selectPeekTurnIds, selectPeekRunning } =
      await import("@/stores/work-peek");
    const state = await load(request());
    const reply = (turnId: string, replyId: string) => ({ turnId, replyId });
    expect(ids(selectTurnSteps(state, reply("a", "reply-1")))).toEqual(["step-1"]);
    expect(ids(selectTurnSteps(state, reply("a", "reply-2")))).toEqual(["step-2"]);
    expect(ids(selectTurnSteps(state, reply("c", "answer")))).toEqual(["step-3"]);
    expect(selectPeekTurn(state, reply("a", "reply-1"))).toEqual(turnMeta({ startedAt: 1_000, endedAt: 1_500, durationMs: 500 }));
    expect(selectPeekTurn(state, reply("c", "answer"))).toEqual(turnMeta({ startedAt: 3_000, endedAt: 9_000, durationMs: 6_000 }));
    expect(selectPeekTurnIds(state, reply("c", "answer"))).toEqual(["a", "b", "c"]);
    expect(selectPeekTurnIds(state, reply("a", "reply-2"))).toEqual(["a"]);
    expect(selectPeekRunning(state, reply("c", "answer"))).toBe(false);
  });

  test("a peek opened from the live line covers the whole request, whichever of its runs it was opened in", async () => {
    const { selectPeekTurnIds, selectTurnSteps, selectPeekRunning, selectPeekTurn } =
      await import("@/stores/work-peek");
    const earlier: UiMessage[] = [
      userRow({ id: "z", turnId: "z", sourceIndex: 1, content: "an older request" }),
      activity("z-work", "z", 2, call({ id: "z-step" })),
      says("z-reply", "z", 3, 500),
    ];
    const running = request().slice(0, -1);
    running[7] = meta("c", 30, 8_000, null);
    const state = await load([...earlier, ...running], { running: true, currentTurnId: "c" });
    expect(selectPeekTurnIds(state, { turnId: "a", replyId: null })).toEqual(["a", "b", "c"]);
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: null }))).toEqual(["step-1", "step-2", "step-3"]);
    expect(selectPeekRunning(state, { turnId: "a", replyId: null })).toBe(true);
    expect(selectPeekTurn(state, { turnId: "a", replyId: null })).toEqual(turnMeta({ startedAt: 1_000, endedAt: null, durationMs: null }));
    expect(selectPeekTurnIds(state, { turnId: "z", replyId: null })).toEqual(["z"]);
    expect(selectPeekRunning(state, { turnId: "z", replyId: null })).toBe(false);
  });

  test("a message sent while Arden works does not split the request", async () => {
    const { selectPeekTurnIds } = await import("@/stores/work-peek");
    const rows = request();
    rows.splice(7, 0, userRow({ id: "steer", turnId: "b", startsTurn: false, content: "also check prices" }));
    const state = await load(rows);
    expect(selectPeekTurnIds(state, { turnId: "a", replyId: null })).toEqual(["a", "b", "c"]);
  });

  test("a finished run's paged-in work lands between the replies it was done between", async () => {
    const { selectTurnSteps } = await import("@/stores/work-peek");
    const rows = request();
    const windowed = rows.filter((row) => row.role !== UI_ROLE.activity);
    const { useStore } = await import("@/stores");
    const state = await load(windowed, {
      messages: new Map(rows.map((row) => [row.id, row] as const)),
      turnWork: new Map([
        ["a", { authorityBefore: UNKNOWN_AUTHORITY, ids: ["a-work-1", "a-work-2"] }],
        ["b", { authorityBefore: UNKNOWN_AUTHORITY, ids: ["b-work"] }],
      ]),
    });
    expect(useStore.getState().order).not.toContain("a-work-1");
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: "reply-1" }))).toEqual(["step-1"]);
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: "reply-2" }))).toEqual(["step-2"]);
    expect(ids(selectTurnSteps(state, { turnId: "c", replyId: "answer" }))).toEqual(["step-3"]);
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: null }))).toEqual(["step-1", "step-2", "step-3"]);
  });

  test("a work row that is both in the window and paged in is listed once", async () => {
    const { selectTurnSteps } = await import("@/stores/work-peek");
    const state = await load(request(), {
      turnWork: new Map([
        ["a", { authorityBefore: UNKNOWN_AUTHORITY, ids: ["a-work-1", "a-work-2"] }],
        ["b", { authorityBefore: UNKNOWN_AUTHORITY, ids: ["b-work"] }],
      ]),
    });
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: null }))).toEqual(["step-1", "step-2", "step-3"]);
  });

  test("a reply shows its steps action when work sits before it, told from the server's call positions before any step is read", async () => {
    const { selectReplyHasWork } = await import("@/stores/work-peek");
    const calls: Record<string, { name: string; seqs: number[] }> = {
      a: { name: "read_file", seqs: [13] },
      b: { name: "skill", seqs: [21] },
    };
    const rows = request()
      .filter((row) => row.role !== UI_ROLE.activity)
      .map((row): UiMessage => {
        const call = calls[row.id];
        if (call === undefined || row.turn === null) return row;
        const toolCalls: TurnToolCallCount[] = [{ name: call.name, display_name: { kind: "unnamed" }, count: 1, rejected: 0, seqs: call.seqs }];
        return { ...row, turn: { ...row.turn, hasWork: true, hasToolWork: true, toolCalls } };
      });
    const state = await load(rows);
    expect(selectReplyHasWork(state, "reply-1")).toBe(false);
    expect(selectReplyHasWork(state, "reply-2")).toBe(true);
    expect(selectReplyHasWork(state, "answer")).toBe(false);
  });

  test("a reply's peek holds no helper that still runs; a finished one belongs to the turn span that spawned it", async () => {
    const { selectTurnSpawnedChildIds, selectReplyHasWork } = await import("@/stores/work-peek");
    const { useStore } = await import("@/stores");
    const seed = (status: BackgroundAgent["status"]) =>
      load(request().filter((row) => row.role !== UI_ROLE.activity), {
        backgroundAgents: {
          ...useStore.getState().backgroundAgents,
          rows: {
            "chat:long": helper({ taskId: "long", childSessionId: "child-long", parentTurnId: "b", createdAt: 2_000, updatedAt: 20_000, status }),
            "chat:before": helper({ taskId: "before", childSessionId: "child-before", parentTurnId: "earlier", createdAt: 100, updatedAt: 900, status: "completed" }),
            "elsewhere:foreign": helper({ taskId: "foreign", sessionId: "elsewhere", childSessionId: "child-foreign", parentTurnId: "b", createdAt: 2_000, updatedAt: 5_500 }),
          },
        },
      });
    const running = await seed("running");
    for (const replyId of ["reply-1", "reply-2", "answer"]) {
      const turnId = replyId === ANSWER_REPLY_ID ? "c" : "a";
      expect(selectTurnSpawnedChildIds(running, { turnId, replyId })).toEqual([]);
    }
    expect(selectReplyHasWork(running, "answer")).toBe(false);
    expect(selectTurnSpawnedChildIds(running, { turnId: "c", replyId: null })).toEqual(["child-long"]);

    const done = await seed("completed");
    expect(selectTurnSpawnedChildIds(done, { turnId: "a", replyId: "reply-1" })).toEqual([]);
    expect(selectTurnSpawnedChildIds(done, { turnId: "a", replyId: "reply-2" })).toEqual([]);
    expect(selectTurnSpawnedChildIds(done, { turnId: "c", replyId: "answer" })).toEqual(["child-long"]);
    expect(selectReplyHasWork(done, "answer")).toBe(true);
  });

  test("a child agent from turn 1 that finishes during turn 2 stays attributed to turn 1 and never leaks into turn 2", async () => {
    const { selectTurnSpawnedChildIds, selectReplyHasWork } = await import("@/stores/work-peek");
    const { backgroundAgentFromSession, reduceBackgroundAgentsFromSessions } = await import(
      "@/stores/background-agent-domain"
    );
    const { useStore } = await import("@/stores");

    const childFromTurn1Session = {
      session_id: "child-t1",
      public_ref: "ref-child-t1",
      presentation: { kind: "execution", label: "Agent", title: "Turn 1 helper", owner: { kind: "none" } },
      name: { kind: "named", name: "Turn 1 helper" },
      started_at: new Date(1_200).toISOString(),
      last_activity: new Date(4_500).toISOString(),
      has_unread: false,
      message_count: 2,
      space: { kind: "none" },
      chat_model: { kind: "inherited" },
      service_tier: { kind: "inherited" },
      session_type: "agent",
      origin_automation: { kind: "none" },
      parent: {
        kind: "agent",
        session_id: "chat",
        run_id: "run-1",
        parent_turn_id: "t1",
        tool_call_id: "call-1",
        step: { kind: "none" }
      },
      run: { kind: "settled", run_id: "child-run-1", status: "completed" },
      checkpoint_seq: 0,
      latest_event_seq: 1,
      pending_approvals_count: 0,
      pending_connections_count: 0,
      triage: { kind: "none" },
      fork: { kind: "none" },
      thread_source: { kind: "none" },
      origin: "ordinary",
      current_activity: { kind: "idle" }
    } as const;

    const legacyChildWithoutParentTurn = {
      ...childFromTurn1Session,
      session_id: "child-legacy",
      public_ref: "ref-child-legacy",
      started_at: new Date(3_500).toISOString(),
      last_activity: new Date(4_000).toISOString(),
      parent: {
        kind: "agent",
        session_id: "chat",
        run_id: "run-legacy",
        parent_turn_id: null,
        tool_call_id: "call-legacy",
        step: { kind: "none" }
      }
    } as const;

    expect(backgroundAgentFromSession(childFromTurn1Session)?.parentTurnId).toBe("t1");
    expect(backgroundAgentFromSession(legacyChildWithoutParentTurn)?.parentTurnId).toBeNull();

    const twoTurns: UiMessage[] = [
      userRow({
        id: "t1",
        turnId: "t1",
        sourceIndex: 1,
        content: "first request",
        turn: turnMeta({ startedAt: 1_000, endedAt: 2_000, durationMs: 1_000 }),
      }),
      says("reply-t1", "t1", 2, 2_000),
      userRow({
        id: "t2",
        turnId: "t2",
        sourceIndex: 3,
        content: "second request",
        turn: turnMeta({ startedAt: 3_000, endedAt: 6_000, durationMs: 3_000 }),
      }),
      says("reply-t2", "t2", 4, 6_000),
    ];

    const state = await load(twoTurns, {
      backgroundAgents: reduceBackgroundAgentsFromSessions(useStore.getState().backgroundAgents, [
        childFromTurn1Session,
        legacyChildWithoutParentTurn,
      ]),
    });

    expect(selectTurnSpawnedChildIds(state, { turnId: "t1", replyId: "reply-t1" })).toEqual([
      "child-t1",
    ]);
    expect(selectTurnSpawnedChildIds(state, { turnId: "t1", replyId: null })).toEqual([
      "child-t1",
    ]);
    expect(selectReplyHasWork(state, "reply-t1")).toBe(true);

    expect(selectTurnSpawnedChildIds(state, { turnId: "t2", replyId: "reply-t2" })).toEqual([]);
    expect(selectTurnSpawnedChildIds(state, { turnId: "t2", replyId: null })).toEqual([]);
    expect(selectReplyHasWork(state, "reply-t2")).toBe(false);
  });

  test("a workflow step's agents are helpers of its peek", async () => {
    const { selectTurnSpawnedChildIds } = await import("@/stores/work-peek");
    const workflow = call({ id: "call_s2SAOK", kind: "code_mode", semanticKind: "code" });
    const agents = [
      helper({ taskId: "a", sessionId: "other", childSessionId: "child-a", parentToolCallId: "call_s2SAOK:workflow:f399c10dbaa285268cf0:0:0", parentStepToolCallId: "call_s2SAOK", status: "completed" }),
      helper({ taskId: "b", sessionId: "other", childSessionId: "child-b", parentToolCallId: "call_s2SAOKx:workflow:1eba040aa8071482a5c4:0:0", parentStepToolCallId: "call_s2SAOKx", status: "completed" }),
      helper({ taskId: "c", sessionId: "other", childSessionId: "child-c" }),
    ];
    const { useStore } = await import("@/stores");
    const state = await load([activity("m1", "t1", 1, workflow)], {
      backgroundAgents: {
        ...useStore.getState().backgroundAgents,
        rows: Object.fromEntries(agents.map((agent) => [`${agent.sessionId}:${agent.taskId}`, agent])),
      },
    });
    expect(selectTurnSpawnedChildIds(state, { turnId: "t1", replyId: null })).toEqual(["child-a"]);
  });
});

describe("turnMeta", () => {
  test("two reads of the same times compare equal field by field, so a shallow selector settles", () => {
    const times = { startedAt: 1, endedAt: 2, durationMs: 1 };
    const first = turnMeta(times);
    const second = turnMeta(times);
    expect(second.toolCalls).toBe(first.toolCalls);
    expect(second.workBefore).toBe(first.workBefore);
    expect({ ...second, toolCalls: null, workBefore: null }).toEqual({
      ...first,
      toolCalls: null,
      workBefore: null
    });
  });
});

describe("code_mode operationLabel", () => {
  test("does not falsely report backgrounded when trace is missing and surfaces live phases, subcalls, and deliverables", async () => {
    const { operationLabel } = await import("@/domain/activity/operationLabel");
    const fresh = call({ id: "c1", kind: "code_mode", semanticKind: "code", status: "ongoing" });
    expect(operationLabel(fresh).subject).toBeNull();

    const phased = call({
      id: "c2",
      kind: "code_mode",
      semanticKind: "code",
      status: "ongoing",
      codeModeTrace: {
        phases: ["Classifying tickets"],
        tools: [],
        agents: [],
        detached: null,
        deliverables: [],
        subcalls: { active: 3, completed: 4, failed: 0 },
        replReset: null
      }
    });
    expect(operationLabel(phased)).toMatchObject({
      verb: "Classifying tickets",
      subject: { kind: "text", value: "4 / 7 model calls" }
    });

    const delivered = call({
      id: "c3",
      kind: "code_mode",
      semanticKind: "code",
      status: "executed",
      codeModeTrace: {
        phases: [],
        tools: [],
        agents: [],
        detached: null,
        deliverables: [{ ref: "arden:managed-output/out~1.text", title: "Report", preview: "ok", bytes: 12, lines: 1 }],
        subcalls: null,
        replReset: null
      }
    });
    expect(operationLabel(delivered).subject).toEqual({ kind: "text", value: "Saved 1 output" });

    const { liveStepMeta } = await import("@/domain/activity/operationLabel");
    const titled = call({
      id: "c4",
      kind: "code_mode",
      semanticKind: "code",
      status: "ongoing",
      displayTitle: "Triage inbox",
      codeModeTrace: {
        phases: ["Classifying tickets"],
        tools: [],
        agents: [],
        detached: null,
        deliverables: [],
        subcalls: { active: 0, completed: 0, failed: 3 },
        replReset: null
      }
    });
    expect(liveStepMeta(titled)).toBe("3 model calls failed");

    const waitingTitled = call({
      id: "c5",
      kind: "code_mode",
      semanticKind: "code",
      status: "ongoing",
      displayTitle: "Update docs",
      codeModeTrace: {
        phases: ["Writing file"],
        tools: [
          {
            toolCallId: "t1",
            name: "file_write",
            status: "waiting",
            changesState: true,
            args: {},
            preview: null,
            changeEvidence: null
          }
        ],
        agents: [],
        detached: null,
        deliverables: [],
        subcalls: null,
        replReset: null
      }
    });
    expect(liveStepMeta(waitingTitled)).toBe("Waiting for approval");

    const activeSubcallsAfterTools = call({
      id: "c6",
      kind: "code_mode",
      semanticKind: "code",
      status: "ongoing",
      displayTitle: "Analyze logs",
      codeModeTrace: {
        phases: ["Scoring"],
        tools: [
          {
            toolCallId: "t1",
            name: "file_read",
            status: "completed",
            changesState: false,
            args: {},
            preview: null,
            changeEvidence: null
          }
        ],
        agents: [],
        detached: null,
        deliverables: [],
        subcalls: { active: 3, completed: 2, failed: 0 },
        replReset: null
      }
    });
    expect(liveStepMeta(activeSubcallsAfterTools)).toBe("2 / 5 model calls");

    const { settledTrace } = await import("@/stores/workflow-trace");
    const resetOnlyAttempt = settledTrace(
      {
        script: {
          workflow_ref: "wf-1",
          origin_session_ref: "chat",
          status: "failed",
          version: 2,
          attempt: 2,
          origin_run_id: "r1",
          origin_tool_call_id: "tc1",
          failure: { kind: "none" },
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:01.000Z",
          end: { kind: "ended", at: "2026-01-01T00:00:01.000Z" }
        },
        agents: [
          {
            key: "attempt-1-agent",
            label: "Old helper",
            mode: "research",
            status: "completed",
            session_ref: "sess-old",
            attempts: []
          }
        ],
        executions: [
          { attempt: 1, data: { phases: ["Stale attempt"], tools: [], agents: [] } },
          {
            attempt: 2,
            data: {
              phases: [],
              tools: [],
              agents: [],
              repl_reset: "previous script timed out"
            }
          }
        ]
      },
      {
        itemId: "tc1",
        title: "Run",
        workflowRef: "wf-1",
        version: 1,
        status: "running",
        phases: ["Stale attempt"],
        agents: [],
        trace: {
          phases: ["Stale attempt"],
          tools: [],
          agents: [],
          detached: { workflowRef: "wf-1", version: 1, attempt: 1, status: "running" },
          deliverables: [],
          subcalls: null,
          replReset: null
        }
      }
    );
    expect(resetOnlyAttempt?.phases).toEqual([]);
    expect(resetOnlyAttempt?.agents).toEqual([]);
    expect(resetOnlyAttempt?.replReset).toBe("previous script timed out");

    const beforeAttempt2Execution = settledTrace(
      {
        script: {
          workflow_ref: "wf-1",
          origin_session_ref: "chat",
          status: "running",
          version: 2,
          attempt: 2,
          origin_run_id: "r1",
          origin_tool_call_id: "tc1",
          failure: { kind: "none" },
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:01.000Z",
          end: { kind: "open" }
        },
        agents: [
          {
            key: "attempt-1-agent",
            label: "Old helper",
            mode: "research",
            status: "completed",
            session_ref: "sess-old",
            attempts: []
          }
        ],
        executions: [{ attempt: 1, data: { phases: ["Stale attempt"], tools: [], agents: [] } }]
      },
      {
        itemId: "tc1",
        title: "Run",
        workflowRef: "wf-1",
        version: 1,
        status: "running",
        phases: ["Stale attempt"],
        agents: [],
        trace: {
          phases: ["Stale attempt"],
          tools: [],
          agents: [],
          detached: { workflowRef: "wf-1", version: 1, attempt: 1, status: "running" },
          deliverables: [],
          subcalls: null,
          replReset: null
        }
      }
    );
    expect(beforeAttempt2Execution?.phases).toEqual([]);
    expect(beforeAttempt2Execution?.agents).toEqual([]);
    expect(beforeAttempt2Execution?.detached?.attempt).toBe(2);
    const reconciled = settledTrace(
      {
        script: {
          workflow_ref: "wf-1",
          origin_session_ref: "chat",
          status: "succeeded",
          version: 2,
          attempt: 2,
          origin_run_id: "r1",
          origin_tool_call_id: "tc1",
          failure: { kind: "none" },
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:01.000Z",
          end: { kind: "ended", at: "2026-01-01T00:00:01.000Z" }
        },
        agents: [],
        executions: [
          { attempt: 1, data: { phases: ["Stale attempt"], tools: [], agents: [] } },
          {
            attempt: 2,
            data: {
              phases: [],
              tools: [],
              agents: [],
              deliverables: [
                {
                  ref: "arden:managed-output/out~2.text",
                  title: "Attempt 2",
                  preview: "done",
                  bytes: 10,
                  lines: 1
                }
              ],
              subcalls: { active: 0, completed: 2, failed: 0 }
            }
          }
        ]
      },
      {
        itemId: "tc1",
        title: "Run",
        workflowRef: "wf-1",
        version: 1,
        status: "running",
        phases: [],
        agents: [],
        trace: {
          phases: [],
          tools: [],
          agents: [],
          detached: { workflowRef: "wf-1", version: 1, attempt: 1, status: "running" },
          deliverables: [],
          subcalls: null,
          replReset: null
        }
      }
    );
    expect(reconciled?.phases).toEqual([]);
    expect(reconciled?.deliverables.map((d) => d.title)).toEqual(["Attempt 2"]);
    expect(reconciled?.subcalls).toEqual({ active: 0, completed: 2, failed: 0 });
  });
});
