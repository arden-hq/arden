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
