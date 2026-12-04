import { describe, expect, test } from "bun:test";
import { TOKEN_CAP } from "@arden-hq/protocol/settings";
import {
  EVENT_ITEM,
  EVENT_RUN,
  HOME_CHAT,
  SOURCE_ITEM,
  SOURCE_KIND,
  SOURCE_LINK,
  SOURCE_REVISION,
  SOURCE_SENDER,
  SOURCE_TURN,
  SPACE_TASK_CAPTURE_BASIS,
  TASK_ACTIVITY,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CREATOR,
  TASK_DUE,
  TASK_HISTORY,
  TASK_HOLD,
  TASK_NEXT_ATTEMPT,
  TASK_SEQ,
  TASK_SPACE,
  TASK_STATE,
  TASK_STOP,
  type SpaceTask,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { taskEffectiveState } from "@/domain/task/taskTruth";
import { isHeaderActiveTaskState, taskListGroup, type WorkState } from "@/domain/work/workState";
import {
  isTokenBudgetStop,
  taskHistoryRows,
  taskOrigin,
  tokenCapUpgradeOptions,
  unrepeatedRunWords
} from "@/features/work/lib/taskPeek";

type OpenSpaceTask = Extract<SpaceTask, { readonly status: "open" | "deferred" }>;

function makeOpenTask(overrides: Partial<OpenSpaceTask> = {}): OpenSpaceTask {
  return {
    history: { kind: TASK_HISTORY.unrecorded },
    item_id: "task-1",
    task_ref: "task-ref-1",
    space: { kind: TASK_SPACE.space, space_id: "space-1" },
    stable_key: "task-1",
    text: "Finish search redesign",
    body: { kind: TASK_BODY.plain },
    status: "open",
    owner: "worker",
    runs_in: "background",
    work_mode: "full",
    home_chat: { kind: HOME_CHAT.chat, session_id: "chat-1" },
    token_budget: { kind: "capped", tokens: 250_000 },
    block: { kind: TASK_BLOCK.unblocked },
    hold: { kind: TASK_HOLD.none },
    due: { kind: TASK_DUE.none },
    next_attempt: { kind: TASK_NEXT_ATTEMPT.none },
    capture: {
      basis: SPACE_TASK_CAPTURE_BASIS.explicit,
      reason: "The user explicitly asked for a background Task without repeated prompts."
    },
    state: { kind: TASK_STATE.unwritten },
    activity: { kind: TASK_ACTIVITY.idle },
    created_by: { kind: TASK_CREATOR.recorded, by: "worker" },
    seq: { kind: TASK_SEQ.unnumbered },
    block_count: 0,
    created_at: "2026-11-30T10:00:00.000Z",
    updated_at: "2026-11-30T10:05:00.000Z",
    contract: [],
    sources: [
      {
        kind: "chat",
        session_id: "chat-1",
        turn: { kind: SOURCE_TURN.whole_chat },
        revision: { kind: SOURCE_REVISION.unrecorded }
      }
    ],
    ...overrides
  };
}

describe("workState grouping and header visibility", () => {
  test.each<[WorkState, "active" | "waiting" | "finished", boolean]>([
    ["needs_you", "active", true],
    ["working", "active", true],
    ["stopped", "active", false],
    ["open", "active", false],
    ["waiting", "waiting", false],
    ["on_hold", "waiting", false],
    ["deferred", "waiting", false],
    ["done", "finished", false],
    ["cancelled", "finished", false]
  ])("%s belongs to %s and header active is %s", (state, group, headerActive) => {
    expect(taskListGroup(state)).toBe(group);
    expect(isHeaderActiveTaskState(state)).toBe(headerActive);
  });
});

describe("taskEffectiveState", () => {
  test("elevates an open Task to needs_you when questions or approvals wait", () => {
    const item = makeOpenTask({ activity: { kind: TASK_ACTIVITY.working } });
    expect(taskEffectiveState({ item, openQuestions: 1, pendingApprovals: 0 })).toEqual({
      state: "needs_you",
      asking: true
    });
    expect(taskEffectiveState({ item, openQuestions: 0, pendingApprovals: 2 })).toEqual({
      state: "needs_you",
      asking: true
    });
  });

  test("does not mark a finished or stopped Task as asking", () => {
    const base = makeOpenTask();
    const done: SpaceTask = {
      ...base,
      status: "done",
      completed_at: "2026-11-30T11:00:00.000Z"
    };
    expect(taskEffectiveState({ item: done, openQuestions: 1, pendingApprovals: 1 })).toEqual({
      state: "done",
      asking: false
    });
    const stopped = makeOpenTask({
      activity: {
        kind: TASK_ACTIVITY.stopped,
        stop: { kind: TASK_STOP.recorded, reason: "Failed", stop_kind: "failed" }
      }
    });
    expect(taskEffectiveState({ item: stopped, openQuestions: 1, pendingApprovals: 0 })).toEqual({
      state: "stopped",
      asking: false
    });
  });
});

describe("token cap recovery", () => {
  test("detects token budget stops and offers strictly larger upgrades plus unlimited", () => {
    const item = makeOpenTask({
      activity: {
        kind: TASK_ACTIVITY.stopped,
        stop: {
          kind: TASK_STOP.recorded,
          reason: "Token budget reached",
          stop_kind: "failed"
        }
      },
      token_budget: { kind: "capped", tokens: 250_000 }
    });
    expect(isTokenBudgetStop(item, "Token budget reached")).toBe(true);
    const options = tokenCapUpgradeOptions(item.token_budget);
    expect(options.length).toBeGreaterThan(1);
    expect(options.at(-1)).toEqual({ kind: TOKEN_CAP.uncapped });
    for (const option of options) {
      if (option.kind === TOKEN_CAP.capped) expect(option.tokens).toBeGreaterThan(250_000);
    }
  });
});

describe("taskHistoryRows", () => {
  test("shows human source origin instead of capture meta-prose and labels notes cleanly", () => {
    const item = makeOpenTask();
    const comments: SpaceWorkPage["comments"] = [
      {
        comment_id: 1,
        space: item.space,
        item_id: item.item_id,
        kind: "note",
        author: "user",
        body: "Focus on desktop first",
        created_at: "2026-11-30T10:10:00.000Z"
      },
      {
        comment_id: 2,
        space: item.space,
        item_id: item.item_id,
        kind: "ask",
        author: "agent",
        body: "Should I include mobile?",
        created_at: "2026-11-30T10:12:00.000Z"
      }
    ];
    const events: SpaceWorkPage["events"] = [
      {
        event_id: 10,
        space: item.space,
        item: { kind: EVENT_ITEM.item, item_id: item.item_id },
        run: { kind: EVENT_RUN.none },
        event_type: "created",
        content: { kind: "summary", text: "Created" },
        source_refs: [],
        created_at: "2026-11-30T10:00:00.000Z"
      }
    ];
    const rows = taskHistoryRows(item, events, comments, [], {
      kind: "chat",
      label: "Job Applications"
    });
    const created = rows.find((row) => row.id === "capture");
    expect(created?.text).toBe("Started from");
    expect(created?.source).toEqual({ kind: "chat", label: "Job Applications" });
    expect(rows.some((row) => row.text.includes("explicitly asked"))).toBe(false);
    expect(rows.find((row) => row.id === "comment:1")?.verb).toBe("Note");
    expect(rows.find((row) => row.id === "comment:2")?.verb).toBe("Question");
  });

  test("surfaces connection_item sources for event-created Tasks even when a Space post chat source is also recorded", () => {
    const githubTask = makeOpenTask({
      sources: [
        {
          kind: SOURCE_KIND.chat,
          session_id: "space-chat-1",
          turn: { kind: SOURCE_TURN.turn, turn_id: "post:1" },
          revision: { kind: SOURCE_REVISION.recorded, revision: "post:1" }
        },
        {
          kind: SOURCE_KIND.connection_item,
          item_id: "item-gh-1",
          revision: "rev-1",
          item: {
            kind: SOURCE_ITEM.recorded,
            source: "github",
            title: "Fix flaky mobile build",
            sender: { kind: SOURCE_SENDER.named, name: "octocat" },
            link: { kind: SOURCE_LINK.linked, url: "https://github.com/acme/arden/pull/42" }
          }
        }
      ]
    });
    const origin = taskOrigin(githubTask, [
      { session_id: "space-chat-1", name: { kind: "named", name: "Engineering" } }
    ]);
    expect(origin).toEqual({
      kind: "connection_item",
      label: "GitHub: Fix flaky mobile build",
      url: "https://github.com/acme/arden/pull/42"
    });
    const rows = taskHistoryRows(githubTask, [], [], [], origin);
    expect(rows.find((row) => row.id === "capture")).toMatchObject({
      text: "Started from",
      source: {
        kind: "connection_item",
        label: "GitHub: Fix flaky mobile build",
        url: "https://github.com/acme/arden/pull/42"
      }
    });

    const multiMailTask = makeOpenTask({
      sources: [
        {
          kind: SOURCE_KIND.connection_item,
          item_id: "item-mail-1",
          revision: "rev-1",
          item: {
            kind: SOURCE_ITEM.recorded,
            source: "gmail",
            title: "Invoice due Friday",
            sender: { kind: SOURCE_SENDER.named, name: "billing@example.com" },
            link: { kind: SOURCE_LINK.unlinked }
          }
        },
        {
          kind: SOURCE_KIND.connection_item,
          item_id: "item-mail-2",
          revision: "rev-2",
          item: { kind: SOURCE_ITEM.unrecorded }
        }
      ]
    });
    expect(taskOrigin(multiMailTask, [])).toEqual({
      kind: "connection_item",
      label: "Gmail: Invoice due Friday and 1 more",
      url: undefined
    });

    const unrecordedTask = makeOpenTask({
      sources: [
        {
          kind: SOURCE_KIND.connection_item,
          item_id: "item-old-1",
          revision: "rev-1",
          item: { kind: SOURCE_ITEM.unrecorded }
        }
      ]
    });
    expect(taskOrigin(unrecordedTask, [])).toEqual({
      kind: "connection_item",
      label: "a connected item",
      url: undefined
    });
  });
});

describe("unrepeatedRunWords", () => {
  test("suppresses run words that duplicate the stop reason or update card", () => {
    expect(
      unrepeatedRunWords(
        "OpenAI WebSocket handshake failed with status 403",
        "OpenAI WebSocket handshake failed with status 403",
        undefined
      )
    ).toBeNull();
    expect(
      unrepeatedRunWords("Done.", "Stopped", "Done.")
    ).toBeNull();
    expect(
      unrepeatedRunWords("Extra detail from the run.", "Stopped", "Different update.")
    ).toBe("Extra detail from the run.");
  });
});
