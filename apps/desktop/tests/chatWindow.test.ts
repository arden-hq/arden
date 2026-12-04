import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import type { ScrollEngine, ScrollWindowPort } from "@/lib/dom/scrollEngineTypes";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("moving the viewport keeps measured row heights and never keeps estimates as heights", async () => {
  const { useChatWindow } = await import("@/features/chat/hooks/useChatWindow");
  const { TAIL_OPENING } = await import("@/features/chat/lib/chatVirtualizer");
  const { chatRowHeights } = await import("@/features/chat/lib/chatRowHeights");
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "offsetHeight", { value: 600, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  document.body.append(scroller);
  const scrollRef: RefObject<HTMLElement | null> = { current: scroller };
  let port: ScrollWindowPort | undefined;
  const engine: ScrollEngine = {
    attachScroller: () => {},
    attachContent: () => {},
    attachInset: () => {},
    observe: () => {},
    bindWindow: (next) => {
      port = next;
    },
    follow: () => {},
    land: () => () => {},
    hold: () => {},
    reconcile: () => {},
    subscribe: () => () => {},
    view: () => ({ following: true, nearTail: true })
  };
  const entries = Array.from({ length: 40 }, (_, index) => ({ key: `row-${index}` }));
  const layoutContent = { display: new Map(), blocks: [undefined, undefined, undefined] } as const;

  function Harness() {
    useChatWindow({
      sessionId: "chat-window-test",
      entries,
      layoutContent,
      engine,
      scrollRef,
      pinnedKey: undefined,
      opening: TAIL_OPENING
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  if (port === undefined) throw new Error("the chat window did not bind to the scroll engine");
  const bound = port;

  await act(async () => {
    bound.rowMeasured({
      key: "row-39",
      element: document.createElement("div"),
      heightPx: 40,
      widthPx: 600
    });
    for (let move = 0; move < 3; move += 1)
      bound.viewportMoved({ scroller, flush: true, keep: move === 1 ? ["row-10"] : [] });
    bound.reveal("row-5");
  });
  await act(async () => root.unmount());

  const kept = chatRowHeights.restore("chat-window-test");
  expect(kept?.heights.get("row-39")).toBe(40);
  expect([...(kept?.heights.keys() ?? [])]).toEqual(["row-39"]);
});

test("row heights are kept under the chat they were measured in when the chat changes", async () => {
  const { useChatWindow } = await import("@/features/chat/hooks/useChatWindow");
  const { TAIL_OPENING } = await import("@/features/chat/lib/chatVirtualizer");
  const { chatRowHeights } = await import("@/features/chat/lib/chatRowHeights");
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "offsetHeight", { value: 600, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  document.body.append(scroller);
  const scrollRef: RefObject<HTMLElement | null> = { current: scroller };
  let port: ScrollWindowPort | undefined;
  const engine: ScrollEngine = {
    attachScroller: () => {},
    attachContent: () => {},
    attachInset: () => {},
    observe: () => {},
    bindWindow: (next) => {
      port = next;
    },
    follow: () => {},
    land: () => () => {},
    hold: () => {},
    reconcile: () => {},
    subscribe: () => () => {},
    view: () => ({ following: true, nearTail: true })
  };
  const layoutContent = { display: new Map(), blocks: [undefined, undefined, undefined] } as const;
  const chats = {
    "chat-a": Array.from({ length: 10 }, (_, index) => ({ key: `a-${index}` })),
    "chat-b": Array.from({ length: 10 }, (_, index) => ({ key: `b-${index}` }))
  } as const;

  function Harness({ sessionId }: { readonly sessionId: keyof typeof chats }) {
    useChatWindow({
      sessionId,
      entries: chats[sessionId],
      layoutContent,
      engine,
      scrollRef,
      pinnedKey: undefined,
      opening: TAIL_OPENING
    });
    return null;
  }
  const measure = (key: string, heightPx: number) => {
    if (port === undefined) throw new Error("the chat window did not bind to the scroll engine");
    port.rowMeasured({ key, element: document.createElement("div"), heightPx, widthPx: 600 });
  };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness, { sessionId: "chat-a" })));
  await act(async () => measure("a-9", 70));
  await act(async () => root.render(createElement(Harness, { sessionId: "chat-b" })));

  expect([...(chatRowHeights.restore("chat-a")?.heights ?? [])]).toEqual([["a-9", 70]]);
  expect(chatRowHeights.restore("chat-b")).toBeUndefined();

  await act(async () => measure("b-9", 30));
  await act(async () => root.unmount());

  expect([...(chatRowHeights.restore("chat-b")?.heights ?? [])]).toEqual([["b-9", 30]]);
  expect([...(chatRowHeights.restore("chat-a")?.heights ?? [])]).toEqual([["a-9", 70]]);
});

test("hidden rows do not wipe sibling row heights, update adjacent virtual gaps, and are skipped by scroll anchors", async () => {
  const { useChatWindow } = await import("@/features/chat/hooks/useChatWindow");
  const { TAIL_OPENING } = await import("@/features/chat/lib/chatVirtualizer");
  const { chatRowHeights } = await import("@/features/chat/lib/chatRowHeights");
  const { anchorTopOf, captureAnchor } = await import("@/lib/dom/scrollPlan");
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "offsetHeight", { value: 600, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: 600, configurable: true });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 600);
  document.body.append(scroller);
  const scrollRef: RefObject<HTMLElement | null> = { current: scroller };
  let port: ScrollWindowPort | undefined;
  let lastSegments: ReadonlyArray<{ readonly kind: string; readonly key: string; readonly gap?: string }> = [];
  const engine: ScrollEngine = {
    attachScroller: () => {},
    attachContent: () => {},
    attachInset: () => {},
    observe: () => {},
    bindWindow: (next) => {
      port = next;
    },
    follow: () => {},
    land: () => () => {},
    hold: () => {},
    reconcile: () => {},
    subscribe: () => () => {},
    view: () => ({ following: true, nearTail: true })
  };
  const entries = [
    { key: "row-0", gapBefore: "turn" as const },
    { key: "row-1", gapBefore: "turn" as const }
  ];
  const layoutContent = { display: new Map(), blocks: [undefined, undefined, undefined] } as const;

  function Harness() {
    const window = useChatWindow({
      sessionId: "chat-window-hidden-test",
      entries,
      layoutContent,
      engine,
      scrollRef,
      pinnedKey: undefined,
      opening: TAIL_OPENING
    });
    lastSegments = window.segments;
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  if (port === undefined) throw new Error("the chat window did not bind to the scroll engine");
  const bound = port;

  const row0 = document.createElement("div");
  const row1 = document.createElement("div");
  scroller.append(row0, row1);
  await act(async () => {
    bound.reveal("row-0");
    bound.reveal("row-1");
    bound.rowMeasured({ key: "row-0", element: row0, heightPx: 50, widthPx: 600 });
    bound.rowMeasured({ key: "row-1", element: row1, heightPx: 40, widthPx: 600 });
  });

  expect(lastSegments.find((segment) => segment.key === "row-1")?.gap).toBe("turn");

  row0.style.display = "none";
  await act(async () => {
    bound.rowMeasured({ key: "row-0", element: row0, heightPx: 0, widthPx: 0 });
  });

  expect(lastSegments.find((segment) => segment.key === "row-1")?.gap).toBe("none");
  await act(async () => root.unmount());
  const kept = chatRowHeights.restore("chat-window-hidden-test");
  expect(kept?.heights.get("row-0")).toBe(0);
  expect(kept?.heights.get("row-1")).toBe(40);

  const host = document.createElement("div");
  const visibleRow = document.createElement("div");
  visibleRow.dataset.scrollKey = "visible-row";
  const hiddenRow = document.createElement("div");
  hiddenRow.dataset.scrollKey = "hidden-row";
  hiddenRow.style.display = "none";
  host.append(visibleRow, hiddenRow);
  scroller.append(host);

  const captured = captureAnchor(scroller, host, "bottom");
  expect(captured.key).toBe("visible-row");
  expect(anchorTopOf(scroller, { key: "hidden-row", innerId: undefined, edgePx: 0, find: undefined }, host, () => hiddenRow)).toBeUndefined();
  host.remove();
  scroller.remove();
});

test("newly mounted rows measure before scroll reconciliation and commit scroll jumps stay in sync", async () => {
  const { useChatWindow } = await import("@/features/chat/hooks/useChatWindow");
  const { TAIL_OPENING } = await import("@/features/chat/lib/chatVirtualizer");
  const { chatRowHeights } = await import("@/features/chat/lib/chatRowHeights");
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "offsetHeight", { value: 800, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: 800, configurable: true });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 800);
  document.body.append(scroller);
  const scrollRef: RefObject<HTMLElement | null> = { current: scroller };
  let port: ScrollWindowPort | undefined;
  let lastSegments: ReadonlyArray<{ readonly kind: string; readonly key: string; readonly index?: number }> = [];
  let pendingJumpTop: number | null = null;
  const engine: ScrollEngine = {
    attachScroller: () => {},
    attachContent: () => {},
    attachInset: () => {},
    observe: () => {},
    bindWindow: (next) => {
      port = next;
    },
    follow: () => {},
    land: () => () => {},
    hold: () => {},
    reconcile: () => {
      if (pendingJumpTop !== null && port !== undefined) {
        const target = pendingJumpTop;
        pendingJumpTop = null;
        scroller.scrollTop = target;
        port.viewportMoved({ scroller, flush: false, keep: [] });
      }
    },
    subscribe: () => () => {},
    view: () => ({ following: false, nearTail: false })
  };
  const entries = Array.from({ length: 100 }, (_, index) => ({
    key: `row-${index}`,
    gapBefore: "block" as const
  }));
  const layoutContent = { display: new Map(), blocks: [undefined, undefined, undefined] } as const;
  const heightFor = (index: number) => (index % 5 === 4 ? 1200 : 100);

  function Harness() {
    const window = useChatWindow({
      sessionId: "chat-window-sync-measure-test",
      entries,
      layoutContent,
      engine,
      scrollRef,
      pinnedKey: undefined,
      opening: TAIL_OPENING
    });
    lastSegments = window.segments;
    return createElement(
      "div",
      {
        ref: (node: HTMLDivElement | null) => {
          if (node) node.getBoundingClientRect = () => new DOMRect(0, -scroller.scrollTop, 600, 1000);
          return window.attachWindow(node);
        }
      },
      window.segments.map((segment) =>
        segment.kind === "spacer"
          ? createElement("div", { key: segment.key })
          : createElement("div", {
              key: segment.key,
              "data-scroll-key": segment.key,
              ref: (row: HTMLDivElement | null) => {
                if (row) {
                  const height = heightFor(segment.index);
                  row.getBoundingClientRect = () => new DOMRect(0, 0, 600, height);
                }
              }
            })
      )
    );
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));

  pendingJumpTop = 17_800;
  await act(async () => {
    engine.reconcile();
  });

  const drawnIndexes = lastSegments
    .filter((segment): segment is { readonly kind: "row"; readonly key: string; readonly index: number } => segment.kind === "row")
    .map((segment) => segment.index);
  expect(drawnIndexes.length).toBeGreaterThan(0);
  expect(drawnIndexes[0]).toBeLessThanOrEqual(59);
  expect(drawnIndexes.at(-1)).toBeGreaterThanOrEqual(60);

  await act(async () => root.unmount());
  const kept = chatRowHeights.restore("chat-window-sync-measure-test");
  expect(kept?.heights.get("row-59")).toBe(1200);
  expect(kept?.heights.get("row-60")).toBe(100);
  scroller.remove();
});
