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

test("useMirror writes the value on mount, on a new value and on its restart keys only", async () => {
  const { useMirror } = await import("@/lib/react/useMirror");
  const written: string[] = [];
  function Harness({ value, target, tick }: { value: string; target: string; tick: number }) {
    useMirror(value, (next) => written.push(`${target}:${next}:${tick}`), { restartOn: [target] });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (value: string, target: string, tick: number) =>
    act(async () => {
      root.render(createElement(Harness, { value, target, tick }));
    });
  await render("a", "x", 0);
  await render("a", "x", 1);
  await render("b", "x", 2);
  await render("b", "y", 3);
  expect(written).toEqual(["x:a:0", "x:b:2", "y:b:3"]);
  await act(async () => root.unmount());
});
