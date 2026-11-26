import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import type { ObserverOptions } from "@/lib/react/observeLayout";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const live = new Set<FakeResizeObserver>();

class FakeResizeObserver {
  targets: Element[] = [];
  constructor(readonly notify: (entries: readonly ResizeObserverEntry[]) => void) {}
  observe(target: Element) {
    live.add(this);
    this.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    live.delete(this);
    this.targets = [];
  }
}

function harness<Props extends object>(useHook: (props: Props) => void) {
  function Harness(props: Props) {
    useHook(props);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  return {
    render: (props: Props) =>
      act(async () => {
        root.render(createElement(Harness, props));
      }),
    unmount: () => act(async () => root.unmount())
  };
}

test("useAfterLayout runs on dependency change and cleans up before the next run and on unmount", async () => {
  const { useAfterLayout } = await import("@/lib/react/observeLayout");
  const log: string[] = [];
  const view = harness(({ value }: { value: number }) =>
    useAfterLayout(() => {
      log.push(`run ${value}`);
      return () => log.push(`clean ${value}`);
    }, [value])
  );
  await view.render({ value: 1 });
  await view.render({ value: 1 });
  await view.render({ value: 2 });
  await view.unmount();
  expect(log).toEqual(["run 1", "clean 1", "run 2", "clean 2"]);
});

test("useAfterLayout ignores a returned value that is not a cleanup function", async () => {
  const { useAfterLayout } = await import("@/lib/react/observeLayout");
  const log: string[] = [];
  const leaking: () => void = () => log.push("run");
  const view = harness(({ value }: { value: number }) => useAfterLayout(leaking, [value]));
  await view.render({ value: 1 });
  await view.render({ value: 2 });
  await view.unmount();
  expect(log).toEqual(["run", "run"]);
});

test("useResizeObserver measures at once, follows the latest handler, and reconnects on change", async () => {
  Reflect.set(globalThis, "ResizeObserver", FakeResizeObserver);
  const { useResizeObserver } = await import("@/lib/react/observeLayout");
  const element = document.createElement("div");
  const ref = createRef<Element>();
  Reflect.set(ref, "current", element);
  const seen: string[] = [];
  const view = harness(
    ({ tag, step, options }: { tag: string; step: number; options: ObserverOptions }) =>
      useResizeObserver(ref, () => seen.push(tag), [step], options)
  );
  await view.render({ tag: "a", step: 1, options: { immediate: true } });
  expect(seen).toEqual(["a"]);
  expect(live.size).toBe(1);
  await view.render({ tag: "b", step: 1, options: { immediate: true } });
  expect(seen).toEqual(["a"]);
  for (const observer of live) observer.notify([]);
  expect(seen).toEqual(["a", "b"]);
  await view.render({ tag: "c", step: 2, options: { immediate: true } });
  expect(seen).toEqual(["a", "b", "c"]);
  expect(live.size).toBe(1);
  await view.render({ tag: "c", step: 2, options: { enabled: false } });
  expect(live.size).toBe(0);
  await view.render({ tag: "d", step: 2, options: {} });
  expect(seen).toEqual(["a", "b", "c"]);
  expect(live.size).toBe(1);
  await view.unmount();
  expect(live.size).toBe(0);
});

test("useMutationObserver hears changes under every resolved target", async () => {
  const { useMutationObserver } = await import("@/lib/react/observeLayout");
  const first = document.createElement("div");
  const second = document.createElement("div");
  let heard = 0;
  const view = harness(() =>
    useMutationObserver(
      () => [first, null, second],
      () => {
        heard += 1;
      },
      { childList: true },
      []
    )
  );
  await view.render({});
  await act(async () => {
    first.append(document.createElement("span"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    second.append(document.createElement("span"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(heard).toBe(2);
  await view.unmount();
  first.append(document.createElement("span"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(heard).toBe(2);
});

test("useElementBinding without dependencies rebinds only when the resolved elements change", async () => {
  const { useElementBinding } = await import("@/lib/react/observeLayout");
  const first = document.createElement("div");
  const second = document.createElement("div");
  const log: string[] = [];
  const view = harness(({ target }: { target: Element }) =>
    useElementBinding(
      () => [target],
      ([element]) => {
        const name = element === first ? "first" : "second";
        log.push(`bind ${name}`);
        return () => log.push(`unbind ${name}`);
      },
      undefined,
      { beforePaint: true }
    )
  );
  await view.render({ target: first });
  await view.render({ target: first });
  await view.render({ target: second });
  await view.unmount();
  expect(log).toEqual(["bind first", "unbind first", "bind second", "unbind second"]);
});

test("useResizeObserver's refresh observes the targets found now", async () => {
  Reflect.set(globalThis, "ResizeObserver", FakeResizeObserver);
  const { useResizeObserver } = await import("@/lib/react/observeLayout");
  const list = document.createElement("div");
  let refresh = () => {};
  let measured = 0;
  const view = harness(() => {
    refresh = useResizeObserver(
      () => [list, ...list.children],
      () => {
        measured += 1;
      },
      [],
      { immediate: true }
    );
  });
  await view.render({});
  list.append(document.createElement("span"));
  refresh();
  const [observer] = live;
  expect(observer?.targets).toEqual([list, ...list.children]);
  expect(measured).toBe(2);
  await view.unmount();
});
