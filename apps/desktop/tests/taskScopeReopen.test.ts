import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { PAGE_NEXT } from "@arden-hq/protocol/spaces/work";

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

const empty = {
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
} as unknown as Awaited<ReturnType<typeof spacesApi.fetchWorkPage>>;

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
