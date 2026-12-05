import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  HOME_CHAT,
  PAGE_NEXT,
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
  type SpaceTask,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";

const taskWithSource: SpaceTask = {
  history: { kind: TASK_HISTORY.unrecorded },
  item_id: "task-source-1",
  task_ref: "task-source-ref-1",
  space: { kind: TASK_SPACE.space, space_id: "space-1" },
  stable_key: "task-source-1",
  text: "Follow up on flaky mobile build",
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
    reason: "Created from an event post."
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
      kind: SOURCE_KIND.chat,
      session_id: "chat-1",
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
};

const pageWithTask: SpaceWorkPage = {
  items: [taskWithSource],
  events: [],
  comments: [],
  attachments: [],
  runs: [],
  results: [],
  approvals: [],
  next: { kind: PAGE_NEXT.end }
};

const spacesApi = { ...(await import("@/api/spaces")) };
const questionsApi = { ...(await import("@/api/questions")) };

void mock.module("@/api/spaces", () => ({
  ...spacesApi,
  fetchWorkPage: async () => ({ page: pageWithTask, nextCursor: undefined })
}));

void mock.module("@/api/questions", () => ({
  ...questionsApi,
  fetchQuestions: async () => ({ questions: [], nextCursor: undefined })
}));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  void mock.module("@/api/spaces", () => spacesApi);
  void mock.module("@/api/questions", () => questionsApi);
  await GlobalRegistrator.unregister();
});

test("TaskPeek renders a Task with a source without triggering an infinite update loop", async () => {
  const { MotionConfig } = await import("motion/react");
  const { TaskPeek } = await import("@/features/work/components/TaskPeek");
  const { closeTaskPeek, openTaskPeek } = await import("@/stores/tasks");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  openTaskPeek(taskWithSource.item_id, taskWithSource);
  try {
    await act(async () => {
      root.render(createElement(MotionConfig, { reducedMotion: "always" }, createElement(TaskPeek)));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("Follow up on flaky mobile build");
    expect(document.body.textContent).toContain("GitHub: Fix flaky mobile build");
  } finally {
    await act(async () => {
      closeTaskPeek();
      root.unmount();
    });
    host.remove();
  }
});
