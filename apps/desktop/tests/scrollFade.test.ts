import { afterAll, beforeAll, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("the bottom fade clears when a hidden fold drops the scroll height", async () => {
  const { createScrollFadeRuntime, SCROLL_FADE_OPTIONS } = await import(
    "@/components/ui/scrollFadeRuntime"
  );
  const { watchFade } = createScrollFadeRuntime(SCROLL_FADE_OPTIONS);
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

test("the serialized tooltip fade uses the reverse column and observes new children", async () => {
  const { createScrollFadeRuntime, SCROLL_FADE_OPTIONS } = await import(
    "@/components/ui/scrollFadeRuntime"
  );
  let observations = 0;
  const { watchFade } = runInNewContext(
    `(${createScrollFadeRuntime.toString()})(${JSON.stringify(SCROLL_FADE_OPTIONS)})`,
    {
      getComputedStyle: (element: Element) => getComputedStyle(element),
      ResizeObserver: class {
        observe() {
          observations += 1;
        }
        disconnect() {}
      },
      MutationObserver
    }
  );
  const scroller = document.createElement("div");
  scroller.style.flexDirection = "column-reverse";
  Object.defineProperties(scroller, {
    scrollTop: { value: -10 },
    scrollHeight: { value: 120 },
    clientHeight: { value: 100 }
  });
  document.body.append(scroller);

  const stop = watchFade(scroller, { start: 20, end: 20 });
  expect(scroller.style.getPropertyValue("--sf-top")).toBe("10px");
  expect(scroller.style.getPropertyValue("--sf-bottom")).toBe("10px");
  expect(observations).toBe(1);

  scroller.append(document.createElement("div"));
  await settle();
  expect(observations).toBe(3);

  stop();
  expect(scroller.style.getPropertyValue("--sf-top")).toBe("");
  scroller.remove();
});

test("horizontal scroll fade does not turn vertical wheel scrolling into horizontal scroll", async () => {
  const { createScrollFadeRuntime, SCROLL_FADE_OPTIONS } = await import(
    "@/components/ui/scrollFadeRuntime"
  );
  const { watchFade } = createScrollFadeRuntime(SCROLL_FADE_OPTIONS);
  const scroller = document.createElement("div");
  document.body.append(scroller);
  let scrollLeft = 0;
  Object.defineProperties(scroller, {
    scrollWidth: { configurable: true, get: () => 800 },
    clientWidth: { configurable: true, get: () => 300 },
    scrollLeft: {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = Math.max(0, Math.min(500, value));
      }
    }
  });

  const stop = watchFade(scroller, { x: true });
  const event = new WheelEvent("wheel", { deltaY: 120, cancelable: true });
  scroller.dispatchEvent(event);

  expect(scrollLeft).toBe(0);
  expect(event.defaultPrevented).toBe(false);

  stop();
  scroller.remove();
});
