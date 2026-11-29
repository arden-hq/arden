import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { FrameBatch } from "@/lib/dom/schedule";

const SECOND_LABEL = "b";


beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const frames = (count: number) =>
  act(async () => {
    for (let at = 0; at < count; at += 1)
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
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

interface FramesProbe {
  readonly frames: number | null;
  readonly label: string;
  readonly restart: number;
  readonly seen: string[];
}

test("useAfterFrames runs the latest run after its frames, restarts on its keys and stops on null", async () => {
  const { useAfterFrames } = await import("@/lib/react/useFrames");
  const { render, unmount } = harness((props: FramesProbe) =>
    useAfterFrames(() => props.seen.push(props.label), props.frames, {
      restartOn: [props.restart]
    })
  );
  const seen: string[] = [];
  await render({ frames: 2, label: "first", restart: 0, seen });
  await render({ frames: 2, label: "second", restart: 0, seen });
  await frames(3);
  expect(seen).toEqual(["second"]);
  await render({ frames: 2, label: "third", restart: 1, seen });
  await frames(3);
  expect(seen).toEqual(["second", "third"]);
  await render({ frames: null, label: "fourth", restart: 2, seen });
  await frames(3);
  expect(seen).toEqual(["second", "third"]);
  await unmount();
});

test("useOncePerFrame keeps one batch, runs the latest run once per frame and cancels on unmount", async () => {
  const { useOncePerFrame } = await import("@/lib/react/useFrames");
  const batches: FrameBatch[] = [];
  const seen: string[] = [];
  const { render, unmount } = harness((props: { readonly label: string }) => {
    batches.push(useOncePerFrame(() => seen.push(props.label)));
  });
  await render({ label: "first" });
  await render({ label: "second" });
  expect(batches[0]).toBe(batches[1]);
  batches[1]?.request();
  batches[1]?.request();
  await frames(2);
  expect(seen).toEqual(["second"]);
  batches[1]?.request();
  await unmount();
  await frames(2);
  expect(seen).toEqual(["second"]);
});

test("useFrameRetry retries each frame until it holds", async () => {
  const { useFrameRetry } = await import("@/lib/react/useFrames");
  let tries = 0;
  const { render, unmount } = harness((props: { readonly frames: number | null }) =>
    useFrameRetry(() => (tries += 1) === 3, props.frames)
  );
  await render({ frames: 10 });
  await frames(6);
  expect(tries).toBe(3);
  await unmount();
});

test("usePresentedPaint paints each frame, switches to its interval when still and begins again on its keys", async () => {
  const { usePresentedPaint } = await import("@/lib/react/useFrames");
  const begun: string[] = [];
  const painted: string[] = [];
  const { render, unmount } = harness(
    (props: { readonly everyMs: number | null; readonly label: string }) =>
      usePresentedPaint(
        () => {
          begun.push(props.label);
          return () => painted.push(props.label);
        },
        { everyMs: props.everyMs, restartOn: [props.label] }
      )
  );
  await render({ everyMs: null, label: "a" });
  await frames(3);
  expect(begun).toEqual(["a"]);
  expect(painted.length).toBeGreaterThanOrEqual(2);
  await render({ everyMs: 10, label: "b" });
  expect(begun).toEqual(["a", "b"]);
  expect(painted.at(-1)).toBe("b");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 35));
  });
  expect(painted.filter((label) => label === SECOND_LABEL).length).toBeGreaterThanOrEqual(3);
  await unmount();
  const settled = painted.length;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(painted.length).toBe(settled);
});
