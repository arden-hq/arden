import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Delay } from "@/lib/react/useTimeout";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const wait = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });

function harness<Props extends object>(use: (props: Props) => void) {
  function Harness(props: Props) {
    use(props);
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

interface TimeoutProbe {
  readonly delay: Delay | null;
  readonly label: string;
  readonly restart: number;
  readonly seen: string[];
}

async function timeoutHarness() {
  const { useTimeout } = await import("@/lib/react/useTimeout");
  return harness((props: TimeoutProbe) =>
    useTimeout(() => props.seen.push(props.label), props.delay, { restartOn: [props.restart] })
  );
}

test("useTimeout fires once with the latest run and never after null", async () => {
  const seen: string[] = [];
  const { render, unmount } = await timeoutHarness();
  await render({ delay: 30, label: "first", restart: 0, seen });
  await render({ delay: 30, label: "second", restart: 0, seen });
  await wait(60);
  expect(seen).toEqual(["second"]);
  await render({ delay: null, label: "third", restart: 1, seen });
  await wait(60);
  expect(seen).toEqual(["second"]);
  await unmount();
});

test("useTimeout restarts on its key and clears on unmount", async () => {
  const seen: string[] = [];
  const { render, unmount } = await timeoutHarness();
  await render({ delay: 40, label: "a", restart: 0, seen });
  await wait(25);
  await render({ delay: 40, label: "b", restart: 1, seen });
  await wait(25);
  expect(seen).toEqual([]);
  await wait(30);
  expect(seen).toEqual(["b"]);
  await render({ delay: 20, label: "c", restart: 2, seen });
  await unmount();
  await wait(40);
  expect(seen).toEqual(["b"]);
});

test("useTimeout waits for an absolute deadline", async () => {
  const seen: string[] = [];
  const { render, unmount } = await timeoutHarness();
  const at = Date.now() + 40;
  await render({ delay: { at }, label: "due", restart: 0, seen });
  await wait(15);
  await render({ delay: { at }, label: "due", restart: 0, seen });
  await wait(15);
  expect(seen).toEqual([]);
  await wait(30);
  expect(seen).toEqual(["due"]);
  await unmount();
});

test("useTimeout aborts the signal of a fired run when it restarts", async () => {
  const { useTimeout } = await import("@/lib/react/useTimeout");
  const signals: AbortSignal[] = [];
  const { render, unmount } = harness((props: { readonly restart: number }) =>
    useTimeout((signal) => signals.push(signal), 0, { restartOn: [props.restart] })
  );
  await render({ restart: 0 });
  await wait(10);
  expect(signals.map((signal) => signal.aborted)).toEqual([false]);
  await render({ restart: 1 });
  await wait(10);
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  await unmount();
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
});

test("useThrottledRun keeps a gap between runs and runs the trailing change", async () => {
  const { useThrottledRun } = await import("@/lib/react/useTimeout");
  const seen: [string, number][] = [];
  const start = Date.now();
  const { render, unmount } = harness((props: { readonly value: string }) =>
    useThrottledRun(() => seen.push([props.value, Date.now() - start]), 50, [props.value])
  );
  await render({ value: "a" });
  await wait(10);
  expect(seen.map(([value]) => value)).toEqual(["a"]);
  await render({ value: "b" });
  await render({ value: "c" });
  await wait(20);
  expect(seen.map(([value]) => value)).toEqual(["a"]);
  await wait(40);
  expect(seen.map(([value]) => value)).toEqual(["a", "c"]);
  const [first, second] = seen;
  expect((second?.[1] ?? 0) - (first?.[1] ?? 0)).toBeGreaterThanOrEqual(45);
  await unmount();
});
