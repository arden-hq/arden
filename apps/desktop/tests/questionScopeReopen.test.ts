import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { RUN_PAGE, RUN_QUESTION_STATE } from "@arden-hq/protocol/runs";

const questionsApi = { ...(await import("@/api/questions")) };
type Page = Awaited<ReturnType<typeof questionsApi.fetchQuestions>>;
const reads: Array<{
  readonly signal: AbortSignal | undefined;
  readonly settle: PromiseWithResolvers<Page>;
}> = [];
void mock.module("@/api/questions", () => ({
  ...questionsApi,
  fetchQuestions: (_options: unknown, _cursor: unknown, init: { signal?: AbortSignal } = {}) => {
    const settle = Promise.withResolvers<Page>();
    reads.push({ signal: init.signal, settle });
    init.signal?.addEventListener("abort", () => settle.reject(init.signal?.reason));
    return settle.promise;
  }
}));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  void mock.module("@/api/questions", () => questionsApi);
  await GlobalRegistrator.unregister();
});

const page: Page = { questions: [], nextCursor: undefined };
const options = {
  filter: { kind: "task", item_id: "item-1" },
  state: RUN_QUESTION_STATE.all,
  page: { kind: RUN_PAGE.first }
} as const;

test("questions reopened while the first load is in flight still load", async () => {
  const { useQuestionScope } = await import("@/stores/questions");
  const seen: Array<{ phase: string; initialRead: boolean }> = [];
  function Peek() {
    const { phase, initialRead } = useQuestionScope(options);
    seen.push({ phase, initialRead });
    return null;
  }
  const first = createRoot(document.createElement("div"));
  await act(async () => first.render(createElement(Peek)));
  await act(async () => first.unmount());
  const second = createRoot(document.createElement("div"));
  await act(async () => second.render(createElement(Peek)));
  await act(async () => {
    for (const read of reads) read.settle.resolve(page);
    await Promise.resolve();
  });
  await act(async () => {
    for (const read of reads) read.settle.resolve(page);
  });
  expect(seen.at(-1)).toEqual({ phase: "ready", initialRead: true });
  await act(async () => second.unmount());
});

test("a refresh aborts the read it supersedes", async () => {
  const { useQuestionScope, refreshQuestions } = await import("@/stores/questions");
  reads.length = 0;
  function Peek() {
    useQuestionScope({ ...options, filter: { kind: "task", item_id: "item-2" } });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Peek)));
  await act(async () => {
    void refreshQuestions();
  });
  expect(reads[0]?.signal?.aborted).toBe(true);
  await act(async () => {
    for (const read of reads) read.settle.resolve(page);
  });
  await act(async () => root.unmount());
});
