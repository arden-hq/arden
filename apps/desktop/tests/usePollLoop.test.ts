import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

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
    for (let elapsed = 0; elapsed < ms; elapsed += 1) {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    }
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

test("usePollLoop repeats on the step's delay, stops on null and on unmount", async () => {
  const { usePollLoop } = await import("@/lib/react/usePollLoop");
  const rounds: number[] = [];
  const { render, unmount } = harness((props: { readonly limit: number }) =>
    usePollLoop(
      () => {
        let round = 0;
        return async () => {
          round += 1;
          rounds.push(round);
          return round < props.limit ? 10 : null;
        };
      },
      { restartOn: [props.limit] }
    )
  );
  await render({ limit: 3 });
  expect(rounds).toEqual([1]);
  await wait(60);
  expect(rounds).toEqual([1, 2, 3]);
  await render({ limit: 100 });
  await wait(15);
  expect(rounds.slice(0, 4)).toEqual([1, 2, 3, 1]);
  await unmount();
  const settled = rounds.length;
  await wait(30);
  expect(rounds.length).toBe(settled);
});

test("usePollLoop waits for firstMs and stays off while disabled", async () => {
  const { usePollLoop } = await import("@/lib/react/usePollLoop");
  let runs = 0;
  const { render, unmount } = harness((props: { readonly enabled: boolean }) =>
    usePollLoop(
      () => () => {
        runs += 1;
        return null;
      },
      { enabled: props.enabled, firstMs: 20 }
    )
  );
  await render({ enabled: false });
  await wait(30);
  expect(runs).toBe(0);
  await render({ enabled: true });
  await wait(5);
  expect(runs).toBe(0);
  await wait(30);
  expect(runs).toBe(1);
  await unmount();
});
