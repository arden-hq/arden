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

describe("turn selectors read the store", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://localhost" });
  });
  afterAll(async () => {
    await GlobalRegistrator.unregister();
  });

  const activity = (
    id: string,
    turnId: string,
    ...items: ActivityItem[]
  ): UiMessage => ({
    id,
    turnId,
    role: "activity",
    content: "",
    activity: { items, label: "Called", done: true },
  });

  test("steps follow the transcript order, not the order rows were added to the Map", async () => {
    const { useStore } = await import("@/stores");
    const { selectTurnSpawnedChildIds, selectTurnSteps, selectIsLatestTurn } =
      await import("@/stores/work-peek");
    const agent = call({
      id: "spawn",
      kind: "spawn_agent",
      semanticKind: "agent",
      childAgent: { status: "running", childSessionId: "child-1" },
    });
    const rowsInOrder = [
      activity("m1", "t1", call({ id: "one" })),
      activity("m2", "t1", agent, call({ id: "two" })),
      activity("m3", "t2", call({ id: "other-turn" })),
    ];
    // Added to the Map in reverse: only `order` knows the transcript order.
    const messages = new Map(
      rowsInOrder.toReversed().map((row) => [row.id, row] as const),
    );
    useStore.setState({ messages, order: rowsInOrder.map((row) => row.id) });
    const state = useStore.getState();
    expect(selectTurnSteps(state, "t1").map((item) => item.id)).toEqual([
      "one",
      "two",
    ]);
    expect(selectTurnSpawnedChildIds(state, "t1")).toEqual(["child-1"]);
    expect(selectIsLatestTurn(state, "t2")).toBe(true);
    expect(selectIsLatestTurn(state, "t1")).toBe(false);
  });

  test("a finished turn's paged-in work is read although it is outside the transcript window", async () => {
    const { useStore } = await import("@/stores");
    const { selectTurnSteps } = await import("@/stores/work-peek");
    const owner: UiMessage = {
      id: "t3",
      turnId: "t3",
      role: "assistant",
      content: "done",
    };
    const paged = [
      activity("w1", "t3", call({ id: "first" })),
      activity("w2", "t3", call({ id: "second" })),
    ];
    useStore.setState({
      messages: new Map(
        [owner, ...paged.toReversed()].map((row) => [row.id, row] as const),
      ),
      order: ["t3"],
      turnWork: new Map([
        [
          "t3",
          {
            authorityBefore: undefined,
            ids: ["w1", "w2"],
            hasEarlier: false,
            hasLater: false,
          },
        ],
      ]),
    });
    expect(
      selectTurnSteps(useStore.getState(), "t3").map((item) => item.id),
    ).toEqual(["first", "second"]);
  });
});

describe("hasStoredResult", () => {
  test("a provider-run step has no stored result; a runtime step has", () => {
    expect(hasStoredResult(call({ id: "a", toolExecution: "provider" }))).toBe(
      false,
    );
    expect(hasStoredResult(call({ id: "b", toolExecution: "runtime" }))).toBe(
      true,
    );
    expect(hasStoredResult(call({ id: "c" }))).toBe(true);
  });
});
