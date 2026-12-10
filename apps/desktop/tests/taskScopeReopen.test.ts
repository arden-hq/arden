import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  HOME_CHAT,
  PAGE_NEXT,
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
  type SpaceTask
} from "@arden-hq/protocol/spaces/work";

const spacesApi = { ...(await import("@/api/spaces")) };
const reads: Array<PromiseWithResolvers<Awaited<ReturnType<typeof spacesApi.fetchWorkPage>>>> = [];
void mock.module("@/api/spaces", () => ({
  ...spacesApi,
  fetchWorkPage: () => {
    const read = Promise.withResolvers<Awaited<ReturnType<typeof spacesApi.fetchWorkPage>>>();
    reads.push(read);
    return read.promise;
  }
}));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  void mock.module("@/api/spaces", () => spacesApi);
  await GlobalRegistrator.unregister();
});

const empty: Awaited<ReturnType<typeof spacesApi.fetchWorkPage>> = {
  page: {
    items: [],
    events: [],
    comments: [],
    attachments: [],
    runs: [],
    results: [],
    approvals: [],
    next: { kind: PAGE_NEXT.end }
  },
  nextCursor: undefined
};

test("a task reopened while its first load is in flight still loads", async () => {
  const { useTaskPage } = await import("@/stores/tasks");
  const phases: string[] = [];
  function Peek() {
    phases.push(useTaskPage({ itemId: "item-1" }).phase);
    return null;
  }
  const first = createRoot(document.createElement("div"));
  await act(async () => first.render(createElement(Peek)));
  await act(async () => first.unmount());
  const second = createRoot(document.createElement("div"));
  await act(async () => second.render(createElement(Peek)));
  await act(async () => {
    for (const read of reads) read.resolve(empty);
    await Promise.resolve();
  });
  await act(async () => {
    for (const read of reads) read.resolve(empty);
  });
  expect(phases.at(-1)).toBe("ready");
  await act(async () => second.unmount());
});

test("cold Space task load retains page-1 items when a later page fails", async () => {
  const { useTaskPage } = await import("@/stores/tasks");
  reads.length = 0;
  let latest: ReturnType<typeof useTaskPage> | undefined;
  function Peek() {
    latest = useTaskPage({ spaceId: "space-partial" });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Peek)));
  const pageOneItem: SpaceTask = {
    history: { kind: TASK_HISTORY.unrecorded },
    item_id: "item-page-1",
    task_ref: "ref-page-1",
    space: { kind: TASK_SPACE.space, space_id: "space-partial" },
    stable_key: "key-page-1",
    text: "First page task",
    body: { kind: TASK_BODY.plain },
    status: "open",
    owner: "worker",
    runs_in: "background",
    work_mode: "full",
    home_chat: { kind: HOME_CHAT.none },
    token_budget: { kind: "capped", tokens: 250_000 },
    block: { kind: TASK_BLOCK.unblocked },
    hold: { kind: TASK_HOLD.none },
    due: { kind: TASK_DUE.none },
    next_attempt: { kind: TASK_NEXT_ATTEMPT.none },
    capture: {
      basis: SPACE_TASK_CAPTURE_BASIS.explicit,
      reason: "Test fixture task."
    },
    state: { kind: TASK_STATE.unwritten },
    activity: { kind: TASK_ACTIVITY.idle },
    created_by: { kind: TASK_CREATOR.recorded, by: "worker" },
    seq: { kind: TASK_SEQ.unnumbered },
    block_count: 0,
    created_at: "2026-11-01T12:00:00.000Z",
    updated_at: "2026-11-01T12:00:00.000Z",
    contract: [],
    sources: []
  };
  await act(async () => {
    reads[0]?.resolve({
      page: {
        ...empty.page,
        items: [pageOneItem],
        next: { kind: PAGE_NEXT.more, cursor: "cursor-2" }
      },
      nextCursor: "cursor-2"
    });
    await Promise.resolve();
  });
  expect(latest?.phase).toBe("loading");
  expect(latest?.page?.items.map((item) => item.item_id)).toEqual(["item-page-1"]);
  await act(async () => {
    reads[1]?.reject(new Error("network failure on page 2"));
    await Promise.resolve();
  });
  expect(latest?.phase).toBe("error");
  expect(latest?.page?.items.map((item) => item.item_id)).toEqual(["item-page-1"]);
  await act(async () => root.unmount());
});
