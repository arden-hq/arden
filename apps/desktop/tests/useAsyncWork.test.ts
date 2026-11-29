import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("useAsyncWork starts once per key and aborts the earlier work on a new key and on unmount", async () => {
  const { useAsyncWork } = await import("@/lib/react/useAsyncWork");
  const signals: { readonly key: string; readonly signal: AbortSignal }[] = [];
  function Harness({ id, tick }: { readonly id: string; readonly tick: number }) {
    useAsyncWork(
      async (signal) => {
        signals.push({ key: `${id}:${tick}`, signal });
      },
      [id]
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (id: string, tick: number) =>
    act(async () => {
      root.render(createElement(Harness, { id, tick }));
    });
  await render("a", 0);
  await render("a", 1);
  expect(signals.map((entry) => entry.key)).toEqual(["a:0"]);
  await render("b", 2);
  expect(signals.map((entry) => entry.key)).toEqual(["a:0", "b:2"]);
  expect(signals.map((entry) => entry.signal.aborted)).toEqual([true, false]);
  await act(async () => root.unmount());
  expect(signals[1]?.signal.aborted).toBe(true);
});
