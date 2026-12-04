import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const frames = async (count: number) => {
  for (let at = 0; at < count; at += 1) await frame();
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("after runs once after the wait and never once cancelled", async () => {
  const { after } = await import("@/lib/dom/schedule");
  const seen: string[] = [];
  after(10, () => seen.push("kept"));
  const cancel = after(10, () => seen.push("cancelled"));
  cancel();
  await wait(30);
  expect(seen).toEqual(["kept"]);
});

test("afterFrames waits the given number of frames and stops when cancelled", async () => {
  const { afterFrames } = await import("@/lib/dom/schedule");
  const seen: number[] = [];
  afterFrames(2, () => seen.push(2));
  afterFrames(1, () => seen.push(1));
  const cancel = afterFrames(2, () => seen.push(0));
  await frame();
  expect(seen).toEqual([1]);
  cancel();
  await frames(3);
  expect(seen).toEqual([1, 2]);
});

test("retryEachFrame stops on success and gives up after its frames", async () => {
  const { retryEachFrame } = await import("@/lib/dom/schedule");
  let held = 0;
  retryEachFrame(() => {
    held += 1;
    return held === 2;
  }, 5);
  let tries = 0;
  let gaveUp = 0;
  retryEachFrame(
    () => {
      tries += 1;
      return false;
    },
    3,
    () => (gaveUp += 1)
  );
  await frames(6);
  expect(held).toBe(2);
  expect(tries).toBe(3);
  expect(gaveUp).toBe(1);
});

test("oncePerFrame runs once for a burst and nothing after cancel", async () => {
  const { oncePerFrame } = await import("@/lib/dom/schedule");
  let runs = 0;
  const batch = oncePerFrame(() => (runs += 1));
  batch.request();
  batch.request();
  await frames(2);
  expect(runs).toBe(1);
  batch.request();
  batch.cancel();
  await frames(2);
  expect(runs).toBe(1);
  batch.request();
  await frames(2);
  expect(runs).toBe(2);
});

test("whenIdle falls back to a timer without idle callbacks", async () => {
  const { whenIdle } = await import("@/lib/dom/schedule");
  const idle = Reflect.get(window, "requestIdleCallback");
  Reflect.set(window, "requestIdleCallback", undefined);
  const seen: string[] = [];
  whenIdle(() => seen.push("ran"), { timeoutMs: 100, fallbackMs: 5 });
  whenIdle(() => seen.push("cancelled"), { timeoutMs: 100, fallbackMs: 5 })();
  await wait(20);
  Reflect.set(window, "requestIdleCallback", idle);
  expect(seen).toEqual(["ran"]);
});

test("pollUntil settles when reached or at the limit and stops checking", async () => {
  const { pollUntil } = await import("@/lib/dom/schedule");
  let checks = 0;
  await pollUntil(() => ++checks === 3, { firstMs: 2, everyMs: 2, limitMs: 1_000 });
  expect(checks).toBe(3);
  let late = 0;
  const started = Date.now();
  await pollUntil(() => (late += 1) < 0, { firstMs: 2, everyMs: 2, limitMs: 20 });
  expect(Date.now() - started).toBeLessThan(200);
  const settled = late;
  await wait(20);
  expect(late).toBe(settled);
});

test("oncePerFrame hands its run the batch so a run can ask for the next frame", async () => {
  const { oncePerFrame } = await import("@/lib/dom/schedule");
  let runs = 0;
  const batch = oncePerFrame((again) => {
    runs += 1;
    if (runs < 3) again.request();
  });
  batch.request();
  await frames(5);
  expect(runs).toBe(3);
});

test("timerSlot keeps only the newest start and reports what is pending", async () => {
  const { timerSlot } = await import("@/lib/dom/schedule");
  const slot = timerSlot();
  const seen: string[] = [];
  slot.start(5, () => seen.push("first"));
  slot.start(5, () => seen.push("second"));
  expect(slot.pending()).toBe(true);
  await wait(20);
  expect(seen).toEqual(["second"]);
  expect(slot.pending()).toBe(false);
  slot.start(5, () => seen.push("third"));
  slot.cancel();
  await wait(20);
  expect(seen).toEqual(["second"]);
});

test("nextPaint yields until after the next frame and resolves immediately when aborted", async () => {
  const { nextPaint } = await import("@/lib/dom/schedule");
  let painted = false;
  const waiting = nextPaint().then(() => {
    painted = true;
  });
  expect(painted).toBe(false);
  await waiting;
  expect(painted).toBe(true);

  const controller = new AbortController();
  let aborted = false;
  const cancelled = nextPaint(controller.signal).then(() => {
    aborted = true;
  });
  controller.abort();
  await cancelled;
  expect(aborted).toBe(true);
});
