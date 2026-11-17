import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// A height Collapse ends by setting `hidden` on its box. The scroll height
// drops, but the scroller and its children keep their size and no node is
// added or removed, so only the attribute change can tell the fade to measure.
test("the bottom fade clears when a hidden fold drops the scroll height", async () => {
  const { createScrollFadeRuntime } = await import("@/components/ui/scrollFadeRuntime");
  const { watchFade } = createScrollFadeRuntime({ className: "scroll-fade" });
  const scroller = document.createElement("div");
  const child = document.createElement("div");
  const fold = document.createElement("div");
  child.append(fold);
  scroller.append(child);
  document.body.append(scroller);
  let scrollHeight = 379;
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 135 });

  const stop = watchFade(scroller, { start: 28, end: 48 });
  expect(scroller.style.getPropertyValue("--sf-bottom")).toBe("48px");

  scrollHeight = 135;
  fold.hidden = true;
  await settle();
  expect(scroller.style.getPropertyValue("--sf-bottom")).toBe("0px");

  stop();
  scroller.remove();
});
