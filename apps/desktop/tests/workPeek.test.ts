import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/types";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  foldTail,
  isPeekStep,
  peekHelpers,
  hasStoredResult,
  stepState,
  type StepState,
} from "@/domain/work/workPeek";
import type { ActivityItem, BackgroundAgent, UiMessage } from "@/stores/types";

const call = (
  fields: Partial<ActivityItem> & { id: string },
): ActivityItem => ({
  kind: "read_file",
  target: "",
  ...fields,
});

const helper = (
  fields: Partial<BackgroundAgent> & { taskId: string },
): BackgroundAgent => ({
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
    [
      "failed outcome",
      { status: "executed", outcome: { status: "failed" } },
      "failed",
    ],
    [
      "denied outcome",
      { status: "executed", outcome: { status: "denied" } },
      "failed",
    ],
    [
      "uncertain outcome is not a failure",
      { status: "executed", outcome: { status: "uncertain" } },
      "done",
    ],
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

describe("isPeekStep", () => {
  const catalog: Record<string, { trail?: string; row?: string }> = {
    todo_write: { trail: "plan" },
    load_skill: { row: "skill" },
    read_file: {},
  };
  const display = (name: string) => catalog[name] ?? {};
  test.each<[string, Partial<ActivityItem>, boolean]>([
    ["a plain tool call", {}, true],
    ["an agent call", { kind: "spawn_agent", semanticKind: "agent" }, false],
    ["a conversation item", { presentation: "conversation" }, false],
    ["a status item", { presentation: "status" }, false],
    ["a plan tool in the trail", { kind: "todo_write" }, false],
    ["a skill load", { kind: "load_skill" }, false],
    ["an internal tool", { kind: "agent_message" }, false],
    ["an ask call", { kind: "ask_user" }, true],
    [
      "a name in another case reads the same catalog row",
      { kind: "Load_Skill" },
      false,
    ],
  ])("%s -> %p", (_name, fields, expected) => {
    expect(isPeekStep(call({ id: "a", ...fields }), display)).toBe(expected);
  });
});

describe("stepLabel", () => {
  const titled = { id: "s", kind: "web_search", displayTitle: "Checking the weather", args: JSON.stringify({ query: "Oslo weather" }) };

  test("a running step reads its title", async () => {
    const { stepLabel } = await import("@/components/domain/work-peek/stepLabel");
    expect(stepLabel(call({ ...titled, status: "ongoing" }))).toBe("Checking the weather");
  });

  test("a finished step reads what it did, not the title it had while running", async () => {
    const { stepLabel } = await import("@/components/domain/work-peek/stepLabel");
    const words = stepLabel(call({ ...titled, status: "done" }));
    expect(words).not.toContain("Checking");
    expect(words).toContain("Oslo weather");
  });
});

describe("foldTail", () => {
  const items = [1, 2, 3, 4, 5];
  test.each([
    [3, false, { hidden: 2, shown: [3, 4, 5], first: 2 }],
    [3, true, { hidden: 0, shown: items, first: 0 }],
    [5, false, { hidden: 0, shown: items, first: 0 }],
    [9, false, { hidden: 0, shown: items, first: 0 }],
  ])("cap %i, open %p", (cap, open, expected) => {
    expect(foldTail(items, cap, open)).toEqual(expected);
  });
  test("an empty list folds nothing", () => {
    expect(foldTail([], 3, false)).toEqual({ hidden: 0, shown: [], first: 0 });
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

  test("a helper that finished in another turn does not appear in the newest turn", () => {
    const result = peekHelpers({
      rows: rows(
        helper({ taskId: "old", childSessionId: "c2", status: "completed" }),
      ),
      sessionId: "chat",
      spawnedChildIds: [],
      latestTurn: true,
    });
    expect(result).toEqual({ working: [], finished: [] });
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

  test("a spawned helper under the chat is listed once", () => {
    const result = peekHelpers({
      rows: rows(helper({ taskId: "a", childSessionId: "ca" })),
      sessionId: "chat",
      spawnedChildIds: ["ca"],
      latestTurn: true,
    });
    expect(names(result.working)).toEqual(["a"]);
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
  ): UiMessage => ({
    id,
    turnId,
    sourceIndex,
    role: UI_ROLE.activity,
    content: "",
    activity: { items, label: "Called", done: true },
  });
  const says = (
    id: string,
    turnId: string,
    sourceIndex: number,
    at: number,
  ): UiMessage => ({
    id,
    turnId,
    sourceIndex,
    role: UI_ROLE.assistant,
    content: `reply ${id}`,
    turn: { startedAt: at, endedAt: at, durationMs: null },
  });
  const meta = (
    id: string,
    sourceIndex: number,
    startedAt: number,
    endedAt: number | null,
  ): UiMessage => ({
    id,
    turnId: id,
    sourceIndex,
    role: UI_ROLE.user,
    sender: { from: { source: INTERACTION_SOURCE.harness, id: "notice" }, kind: "event" },
    content: "",
    turn: {
      startedAt,
      endedAt,
      durationMs: endedAt === null ? null : endedAt - startedAt,
    },
  });

  // One request, the shape of a real one: the owner asks (run a). Arden works, replies, works
  // again and replies again. A helper reports (run b: work, no reply). Arden answers (run c).
  const request = (): UiMessage[] => [
    {
      id: "a",
      turnId: "a",
      sourceIndex: 10,
      role: UI_ROLE.user,
      content: "research this",
      turn: { startedAt: 1_000, endedAt: 3_000, durationMs: 2_000 },
    },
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
    // From the reply before it to the reply itself; the first one starts at the request.
    expect(selectPeekTurn(state, reply("a", "reply-1"))).toEqual({ startedAt: 1_000, endedAt: 1_500, durationMs: 500 });
    expect(selectPeekTurn(state, reply("c", "answer"))).toEqual({ startedAt: 3_000, endedAt: 9_000, durationMs: 6_000 });
    // The runs to read stored steps for: from the earlier reply's run to this reply's.
    expect(selectPeekTurnIds(state, reply("c", "answer"))).toEqual(["a", "b", "c"]);
    expect(selectPeekTurnIds(state, reply("a", "reply-2"))).toEqual(["a"]);
    expect(selectPeekRunning(state, reply("c", "answer"))).toBe(false);
  });

  test("a peek opened from the live line covers the whole request, whichever of its runs it was opened in", async () => {
    const { selectPeekTurnIds, selectTurnSteps, selectPeekRunning, selectPeekTurn } =
      await import("@/stores/work-peek");
    const earlier: UiMessage[] = [
      { id: "z", turnId: "z", sourceIndex: 1, role: UI_ROLE.user, content: "an older request" },
      activity("z-work", "z", 2, call({ id: "z-step" })),
      says("z-reply", "z", 3, 500),
    ];
    const running = request().slice(0, -1);
    running[7] = meta("c", 30, 8_000, null);
    const state = await load([...earlier, ...running], { running: true, currentTurnId: "c" });
    // Opened in run a, before the helper reported: runs b and c joined the request later.
    expect(selectPeekTurnIds(state, { turnId: "a" })).toEqual(["a", "b", "c"]);
    expect(ids(selectTurnSteps(state, { turnId: "a" }))).toEqual(["step-1", "step-2", "step-3"]);
    expect(selectPeekRunning(state, { turnId: "a" })).toBe(true);
    expect(selectPeekTurn(state, { turnId: "a" })).toEqual({ startedAt: 1_000, endedAt: null, durationMs: null });
    // The older request is not part of it, and its own peek does not reach forward.
    expect(selectPeekTurnIds(state, { turnId: "z" })).toEqual(["z"]);
    expect(selectPeekRunning(state, { turnId: "z" })).toBe(false);
  });

  test("a message sent while Arden works does not split the request", async () => {
    const { selectPeekTurnIds } = await import("@/stores/work-peek");
    const rows = request();
    rows.splice(7, 0, { id: "steer", turnId: "b", role: UI_ROLE.user, startsTurn: false, content: "also check prices" });
    const state = await load(rows);
    expect(selectPeekTurnIds(state, { turnId: "a" })).toEqual(["a", "b", "c"]);
  });

  test("an earlier run's paged-in work stays before the rows of a run that is still live", async () => {
    const { selectTurnSteps } = await import("@/stores/work-peek");
    // Run b's work is paged in; run c is live, so its rows carry no stored position yet.
    const rows = request().filter((row) => row.id !== "c" && row.id !== "answer");
    const live: UiMessage = { id: "c-work", turnId: "c", role: UI_ROLE.activity, content: "", activity: { items: [call({ id: "step-4" })], label: "Called", done: false } };
    const windowed = rows.filter((row) => row.id !== "b-work");
    const state = await load([...windowed, live], {
      messages: new Map([...rows, live].map((row) => [row.id, row] as const)),
      turnWork: new Map([["b", { authorityBefore: undefined, ids: ["b-work"], hasEarlier: false, hasLater: false }]]),
      running: true,
      currentTurnId: "c",
    });
    expect(ids(selectTurnSteps(state, { turnId: "c" }))).toEqual(["step-1", "step-2", "step-3", "step-4"]);
  });

  test("a message the owner just sent, with no run id yet, still ends the request before it", async () => {
    const { selectPeekTurnIds } = await import("@/stores/work-peek");
    const state = await load([
      { id: "z", turnId: "z", role: UI_ROLE.user, content: "an older request" },
      says("z-reply", "z", 3, 500),
      { id: "local", role: UI_ROLE.user, content: "a new request" },
      activity("n-work", "n", 9, call({ id: "n-step" })),
    ]);
    expect(selectPeekTurnIds(state, { turnId: "n" })).toEqual(["n"]);
  });

  test("a finished run's paged-in work lands between the replies it was done between", async () => {
    const { selectTurnSteps } = await import("@/stores/work-peek");
    // As after a reload: the window holds the owner's message and the replies; the work rows
    // are outside it, read on demand and listed in `turnWork`.
    const rows = request();
    const windowed = rows.filter((row) => row.role !== UI_ROLE.activity);
    const { useStore } = await import("@/stores");
    const state = await load(windowed, {
      messages: new Map(rows.map((row) => [row.id, row] as const)),
      turnWork: new Map([
        ["a", { authorityBefore: undefined, ids: ["a-work-1", "a-work-2"], hasEarlier: false, hasLater: false }],
        ["b", { authorityBefore: undefined, ids: ["b-work"], hasEarlier: false, hasLater: false }],
      ]),
    });
    expect(useStore.getState().order).not.toContain("a-work-1");
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: "reply-1" }))).toEqual(["step-1"]);
    expect(ids(selectTurnSteps(state, { turnId: "a", replyId: "reply-2" }))).toEqual(["step-2"]);
    expect(ids(selectTurnSteps(state, { turnId: "c", replyId: "answer" }))).toEqual(["step-3"]);
    expect(ids(selectTurnSteps(state, { turnId: "a" }))).toEqual(["step-1", "step-2", "step-3"]);
  });

  test("a reply shows its steps action when work sits before it, told from the server's call positions before any step is read", async () => {
    const { selectReplyHasWork } = await import("@/stores/work-peek");
    // As after a reload, nothing paged in: only the run summaries say where the calls sit.
    // Run a called a tool once, after its first reply. Run b only loaded a skill.
    const calls: Record<string, { name: string; seqs: number[] }> = {
      a: { name: "read_file", seqs: [13] },
      b: { name: "skill", seqs: [21] },
    };
    const rows = request()
      .filter((row) => row.role !== UI_ROLE.activity)
      .map((row): UiMessage => {
        const call = calls[row.id];
        if (call === undefined || row.turn === undefined) return row;
        const toolCalls = [{ name: call.name, display_name: null, count: 1, seqs: call.seqs }];
        return { ...row, turn: { ...row.turn, hasWork: true, hasToolWork: true, toolCalls } };
      });
    const state = await load(rows);
    expect(selectReplyHasWork(state, "reply-1")).toBe(false);
    expect(selectReplyHasWork(state, "reply-2")).toBe(true);
    // A skill load says nothing to the owner, so it is not work behind the answer.
    expect(selectReplyHasWork(state, "answer")).toBe(false);
  });

  test("a helper at work between two replies is behind the later one; an older or foreign one is not", async () => {
    const { selectTurnSpawnedChildIds, selectReplyHasWork } = await import("@/stores/work-peek");
    const agents = [
      // Started after reply-1, finished before the answer: it reported into run b.
      helper({ taskId: "during", childSessionId: "child-during", createdAt: 2_000, updatedAt: 5_500, status: "completed" }),
      helper({ taskId: "before", childSessionId: "child-before", createdAt: 100, updatedAt: 900, status: "completed" }),
      helper({ taskId: "foreign", sessionId: "elsewhere", childSessionId: "child-foreign", createdAt: 2_000, updatedAt: 5_500 }),
    ];
    const { useStore } = await import("@/stores");
    const state = await load(request().filter((row) => row.role !== UI_ROLE.activity), {
      backgroundAgents: {
        ...useStore.getState().backgroundAgents,
        rows: Object.fromEntries(agents.map((agent) => [`${agent.sessionId}:${agent.taskId}`, agent])),
      },
    });
    expect(selectTurnSpawnedChildIds(state, { turnId: "a", replyId: "reply-1" })).toEqual([]);
    expect(selectTurnSpawnedChildIds(state, { turnId: "a", replyId: "reply-2" })).toEqual(["child-during"]);
    expect(selectTurnSpawnedChildIds(state, { turnId: "c", replyId: "answer" })).toEqual(["child-during"]);
    expect(selectReplyHasWork(state, "answer")).toBe(true);
    expect(selectReplyHasWork(state, "reply-1")).toBe(false);
  });

  test("a reply's peek holds no helper that still runs; a finished one is behind the reply it began before", async () => {
    const { selectTurnSpawnedChildIds, selectReplyHasWork } = await import("@/stores/work-peek");
    const { useStore } = await import("@/stores");
    // Started after reply-1 and still working long after the answer.
    const seed = (status: BackgroundAgent["status"]) =>
      load(request().filter((row) => row.role !== UI_ROLE.activity), {
        backgroundAgents: {
          ...useStore.getState().backgroundAgents,
          rows: {
            "chat:long": helper({ taskId: "long", childSessionId: "child-long", createdAt: 2_000, updatedAt: 20_000, status }),
          },
        },
      });
    const running = await seed("running");
    for (const replyId of ["reply-1", "reply-2", "answer"]) {
      const turnId = replyId === "answer" ? "c" : "a";
      expect(selectTurnSpawnedChildIds(running, { turnId, replyId })).toEqual([]);
    }
    // No steps action for a reply whose only work still runs: its peek would be empty.
    expect(selectReplyHasWork(running, "reply-2")).toBe(false);
    // The request's own peek (the live line) holds it.
    expect(selectTurnSpawnedChildIds(running, { turnId: "c" })).toEqual(["child-long"]);

    const done = await seed("completed");
    expect(selectTurnSpawnedChildIds(done, { turnId: "a", replyId: "reply-1" })).toEqual([]);
    expect(selectTurnSpawnedChildIds(done, { turnId: "a", replyId: "reply-2" })).toEqual(["child-long"]);
    expect(selectTurnSpawnedChildIds(done, { turnId: "c", replyId: "answer" })).toEqual([]);
  });

  test("a workflow step's agents are helpers of its peek", async () => {
    const { selectTurnSpawnedChildIds } = await import("@/stores/work-peek");
    // The ids have the shape the engine stores: the step's call id, then the agent's place.
    const workflow = call({ id: "call_s2SAOK", kind: "code_mode", semanticKind: "code" });
    const agents = [
      helper({ taskId: "a", sessionId: "other", childSessionId: "child-a", parentToolCallId: "call_s2SAOK:workflow:f399c10dbaa285268cf0:0:0", status: "completed" }),
      helper({ taskId: "b", sessionId: "other", childSessionId: "child-b", parentToolCallId: "call_s2SAOKx:workflow:1eba040aa8071482a5c4:0:0", status: "completed" }),
      helper({ taskId: "c", sessionId: "other", childSessionId: "child-c" }),
    ];
    const { useStore } = await import("@/stores");
    const state = await load([activity("m1", "t1", 1, workflow)], {
      backgroundAgents: {
        ...useStore.getState().backgroundAgents,
        rows: Object.fromEntries(agents.map((agent) => [`${agent.sessionId}:${agent.taskId}`, agent])),
      },
    });
    expect(selectTurnSpawnedChildIds(state, { turnId: "t1" })).toEqual(["child-a"]);
  });

  test("steps follow the transcript order, not the order rows were added to the Map", async () => {
    const { useStore } = await import("@/stores");
    const { selectTurnSteps } = await import("@/stores/work-peek");
    const rowsInOrder = [
      activity("m1", "t1", 1, call({ id: "one" })),
      activity("m2", "t1", 2, call({ id: "two" })),
    ];
    // Added to the Map in reverse: only `order` knows the transcript order.
    useStore.setState({
      messages: new Map(rowsInOrder.toReversed().map((row) => [row.id, row] as const)),
      order: rowsInOrder.map((row) => row.id),
      turnWork: new Map(),
    });
    expect(ids(selectTurnSteps(useStore.getState(), { turnId: "t1" }))).toEqual(["one", "two"]);
  });
});
