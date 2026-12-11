import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("splitMarkdownBubbles preserves indented code, display math, tables with hr, headings, and loose lists", async () => {
  const { splitMarkdownBubbles } = await import("@arden-hq/protocol/chat");

  expect(splitMarkdownBubbles("Lead summary.\n\n- Point A\n- Point B\n\nClosing note.")).toEqual([
    "Lead summary.",
    "- Point A\n- Point B",
    "Closing note."
  ]);

  expect(
    splitMarkdownBubbles("## Heading\n\nBody under heading.\n\nSecond paragraph.")
  ).toEqual(["## Heading\n\nBody under heading.", "Second paragraph."]);

  expect(
    splitMarkdownBubbles("Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nOutro.")
  ).toEqual(["Intro.", "```ts\nconst a = 1;\n\nconst b = 2;\n```", "Outro."]);

  expect(splitMarkdownBubbles("    const indented = 1;\n\nAfter.")).toEqual([
    "    const indented = 1;",
    "After."
  ]);

  expect(splitMarkdownBubbles("Before.\n\n$$\na = 1\n\nb = 2\n$$\n\nAfter.")).toEqual([
    "Before.",
    "$$\na = 1\n\nb = 2\n$$",
    "After."
  ]);

  expect(
    splitMarkdownBubbles("| A | B |\n| - | - |\n| 1 | 2 |\n---\n\nAfter.")
  ).toEqual(["| A | B |\n| - | - |\n| 1 | 2 |\n---", "After."]);
});

test("AssistantProse renders stacked bubbles with one answer host, zero word-streaming spans, and marks only live arriving bubbles", async () => {
  const { AssistantProse } = await import("@/features/chat/components/AssistantProse");
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = async (content: string, streaming: boolean, entryMotion: boolean) =>
    act(async () => {
      root.render(
        createElement(AssistantProse, {
          content,
          messageId: "m-3",
          sessionId: "s-1",
          streaming,
          beingFixed: false,
          splitBubbles: true,
          entryMotion
        })
      );
    });
  const arriving = () =>
    [...container.querySelectorAll('[data-message-bubble="assistant"]')].map((bubble) =>
      bubble.hasAttribute("data-arrive")
    );

  await render("First.\n\n", true, true);
  await render("First.\n\n- Bullet 1\n- Bullet 2\n\nThird.", true, true);
  expect(container.querySelectorAll("[data-answer-host]").length).toBe(1);
  expect(container.innerHTML).not.toContain("streaming-word-in");
  expect(arriving()).toEqual([false, true, true]);
  await act(async () => root.unmount());

  const history = createRoot(container);
  await act(async () => {
    history.render(
      createElement(AssistantProse, {
        content: "First.\n\nSecond.\n\nThird.",
        messageId: "m-4",
        sessionId: "s-1",
        streaming: false,
        beingFixed: false,
        splitBubbles: true,
        entryMotion: true
      })
    );
  });
  expect(arriving()).toEqual([false, false, false]);
  await act(async () => history.unmount());

  const replay = createRoot(container);
  const renderReplay = async (content: string) =>
    act(async () => {
      replay.render(
        createElement(AssistantProse, {
          content,
          messageId: "m-5",
          sessionId: "s-1",
          streaming: true,
          beingFixed: false,
          splitBubbles: true,
          entryMotion: false
        })
      );
    });
  await renderReplay("First.\n\n");
  await renderReplay("First.\n\nSecond.\n\nThird.");
  expect(arriving()).toEqual([false, false, false]);
  await act(async () => replay.unmount());
});

test("LiveTraceRow dissolves while a bubble lands, shows quiet dots after the beat, and never returns after a fast finish", async () => {
  const { LiveTraceRow } = await import("@/features/chat/components/LiveTraceRow");
  const { setState } = await import("@/stores");
  const { assistantRow, turnMeta } = await import("@/stores/ui-message");
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const answer = (content: string, ended: boolean) =>
    assistantRow({
      id: "m-live",
      turnId: "t-live",
      content,
      turn: ended ? turnMeta({ startedAt: 1, endedAt: 2, durationMs: 1 }) : null
    });
  const publish = (content: string, ended = false) =>
    act(async () => {
      setState({ messages: new Map([["m-live", answer(content, ended)]]) });
    });
  setState({
    connected: true,
    running: true,
    currentSessionId: "s-live",
    currentRunId: "r-live",
    currentTurnId: "t-live",
    inputTakenRunId: null,
    order: ["m-live"],
    messages: new Map([["m-live", answer("First.\n\n", false)]])
  });
  const row = () => container.querySelector(".board-live-row");
  const container = document.createElement("div");
  const root = createRoot(container);
  const mount = () =>
    act(async () => {
      root.render(
        createElement(LiveTraceRow, {
          turnChildIds: ["m-live"],
          answering: true,
          answerId: "m-live"
        })
      );
    });

  await mount();
  expect(row()?.getAttribute("data-live-step")).toBe("composing");
  expect(row()?.hasAttribute("data-out")).toBe(true);
  await act(async () => sleep(450));
  expect(row()?.hasAttribute("data-out")).toBe(false);
  expect(row()?.getAttribute("data-live-step")).toBe("composing");
  expect(row()?.textContent).toBe("");

  await publish("First.\n\nSecond.\n\n");
  expect(row()?.hasAttribute("data-out")).toBe(true);
  await act(async () => sleep(100));
  await publish("First.\n\nSecond.\n\nThird.", true);
  await act(async () => sleep(450));
  expect(row()?.hasAttribute("data-out")).toBe(true);

  await act(async () => root.unmount());
});

test("LiveTraceRow fades out in place when the run ends instead of unmounting in one frame", async () => {
  const { LiveTraceRow } = await import("@/features/chat/components/LiveTraceRow");
  const { AnimatePresence } = await import("motion/react");
  const { setState } = await import("@/stores");
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  setState({
    connected: true,
    running: true,
    currentSessionId: "s-exit",
    currentRunId: "r-exit",
    currentTurnId: "t-exit",
    inputTakenRunId: "r-exit",
    order: [],
    messages: new Map()
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const row = () => container.querySelector(".board-live-row");
  const render = (running: boolean) =>
    act(async () => {
      root.render(
        createElement(
          AnimatePresence,
          { mode: "wait", initial: false },
          running
            ? createElement(LiveTraceRow, {
                key: "live",
                turnChildIds: [],
                answering: false,
                answerId: null
              })
            : null
        )
      );
    });

  await render(true);
  expect(row()?.getAttribute("data-live-step")).toBe("reading");
  expect(row()?.hasAttribute("data-out")).toBe(false);
  await render(false);
  expect(row()?.getAttribute("data-live-step")).toBe("reading");
  expect(row()?.hasAttribute("data-out")).toBe(true);
  await act(async () => sleep(60));
  expect(row()?.hasAttribute("data-out")).toBe(true);
  await act(async () => sleep(140));
  expect(row()).toBeNull();

  await act(async () => root.unmount());
});
