import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement, createRef, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { EventListenerOptions } from "@/lib/react/useEventListener";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

interface Probe {
  readonly target: EventTarget | null | RefObject<EventTarget | null>;
  readonly handler: (event: Event) => void;
  readonly options?: EventListenerOptions;
}

async function mount() {
  const { useEventListener } = await import("@/lib/react/useEventListener");
  function Harness(props: Probe) {
    useEventListener(props.target, "ping", props.handler, props.options);
    return null;
  }
  const host = document.createElement("div");
  const root: Root = createRoot(host);
  const render = (props: Probe) =>
    act(async () => {
      root.render(createElement(Harness, props));
    });
  return { render, unmount: () => act(async () => root.unmount()) };
}

function counted(target: EventTarget) {
  const calls = { add: 0, remove: 0 };
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (...args: Parameters<EventTarget["addEventListener"]>) => {
    calls.add += 1;
    add(...args);
  };
  target.removeEventListener = (...args: Parameters<EventTarget["removeEventListener"]>) => {
    calls.remove += 1;
    remove(...args);
  };
  return calls;
}

test("adds on mount, removes on unmount", async () => {
  const target = new EventTarget();
  const calls = counted(target);
  const seen: string[] = [];
  const { render, unmount } = await mount();
  await render({ target, handler: (event) => seen.push(event.type) });
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["ping"]);
  expect(calls).toEqual({ add: 1, remove: 0 });
  await unmount();
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["ping"]);
  expect(calls.remove).toBe(1);
});

test("uses the latest handler without re-subscribing", async () => {
  const target = new EventTarget();
  const calls = counted(target);
  const seen: string[] = [];
  const { render, unmount } = await mount();
  await render({ target, handler: () => seen.push("first") });
  await render({ target, handler: () => seen.push("second") });
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["second"]);
  expect(calls).toEqual({ add: 1, remove: 0 });
  await unmount();
});

test("enabled toggles the listener", async () => {
  const target = new EventTarget();
  const seen: string[] = [];
  const handler = () => seen.push("hit");
  const { render, unmount } = await mount();
  await render({ target, handler, options: { enabled: false } });
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual([]);
  await render({ target, handler, options: { enabled: true } });
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["hit"]);
  await render({ target, handler, options: { enabled: false } });
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["hit"]);
  await unmount();
});

test("moves to a new target", async () => {
  const first = new EventTarget();
  const second = new EventTarget();
  const seen: string[] = [];
  const handler = () => seen.push("hit");
  const { render, unmount } = await mount();
  await render({ target: first, handler });
  await render({ target: second, handler });
  first.dispatchEvent(new Event("ping"));
  expect(seen).toEqual([]);
  second.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["hit"]);
  await unmount();
});

test("resolves a ref target and passes capture through", async () => {
  const outer = document.createElement("div");
  const inner = document.createElement("span");
  outer.append(inner);
  const ref = createRef<EventTarget>();
  ref.current = outer;
  const seen: string[] = [];
  const { render, unmount } = await mount();
  await render({
    target: ref,
    handler: () => seen.push("captured"),
    options: { capture: true }
  });
  inner.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["captured"]);
  await unmount();
});

test("beforePaint registers and removes the same way", async () => {
  const target = new EventTarget();
  const calls = counted(target);
  const seen: string[] = [];
  const { render, unmount } = await mount();
  await render({ target, handler: () => seen.push("hit"), options: { beforePaint: true } });
  target.dispatchEvent(new Event("ping"));
  expect(seen).toEqual(["hit"]);
  expect(calls.add).toBe(1);
  await unmount();
  expect(calls.remove).toBe(1);
});
