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

test("splitMarkdownBubbles splits on blank lines with list/document guards and stripBubbleBreaks strips legacy markers", async () => {
  const { splitMarkdownBubbles, stripBubbleBreaks } = await import("@arden-hq/protocol/chat");

  const structuredReport =
    "## Summary\n\nParagraph one.\n\n- Point A\n- Point B\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\nClosing note.";
  expect(splitMarkdownBubbles(structuredReport)).toEqual([structuredReport]);

  const emailDraft = "Hi Sam,\n\nQuick update on launch.\n\nBest,\nTimur";
  expect(splitMarkdownBubbles(emailDraft)).toEqual([emailDraft]);

  expect(
    splitMarkdownBubbles("Only Ortiz can come Monday.\n\n- When: 8–10 AM\n- Cost: $95\n\nBook it?")
  ).toEqual(["Only Ortiz can come Monday.\n\n- When: 8–10 AM\n- Cost: $95", "Book it?"]);

  expect(splitMarkdownBubbles("One.\n\nTwo.\n\nThree.\n\nFour.")).toEqual([
    "One.",
    "Two.",
    "Three.\n\nFour."
  ]);

  expect(
    splitMarkdownBubbles("Direct answer.\n<bubble/>\n- Point A\n- Point B\n\n<bubble/>\nFollow-up?")
  ).toEqual(["Direct answer.", "- Point A\n- Point B", "Follow-up?"]);

  expect(
    splitMarkdownBubbles("Example:\n```html\n<bubble/>\n```\n<bubble/>\nSecond bubble.")
  ).toEqual(["Example:\n```html\n<bubble/>\n```", "Second bubble."]);

  expect(splitMarkdownBubbles("<bubble/>\n\nOnly bubble.\n<bubble/>")).toEqual(["Only bubble."]);
  expect(splitMarkdownBubbles("<bubble/>\n")).toEqual([]);

  expect(stripBubbleBreaks("Direct answer.\n<bubble/>\nSecond bubble.")).toBe(
    "Direct answer.\n\nSecond bubble."
  );
  expect(stripBubbleBreaks("```md\n<bubble/>\n```\n<bubble/>\nAfter.")).toBe(
    "```md\n<bubble/>\n```\n\nAfter."
  );
  expect(stripBubbleBreaks(structuredReport)).toBe(structuredReport);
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

  await render("First.\n<bubble/>\n", true, true);
  await render("First.\n<bubble/>\n- Bullet 1\n- Bullet 2\n<bubble/>\nThird.", true, true);
  expect(container.querySelectorAll("[data-answer-host]").length).toBe(1);
  expect(container.innerHTML).not.toContain("streaming-word-in");
  expect(arriving()).toEqual([false, true, true]);
  const link = "First.\n<bubble/>\n[Full plan](file:///private/tmp/experiment";
  await render(link, true, true);
  expect(container.textContent).not.toContain("file://");
  await act(async () => {
    await import("@/components/ui/MarkdownRenderer");
  });
  await render(`${link}.m`, true, true);
  expect(container.innerHTML).not.toContain("streaming-word-in");
  expect(container.textContent).toContain("Full plan");
  expect(container.textContent).not.toContain("file://");
  expect(container.querySelector("a")).toBeNull();
  await render(`${link}.md)`, false, true);
  expect(container.querySelector("a")?.getAttribute("data-local-file-path")).toBe(
    "/private/tmp/experiment.md"
  );
  await act(async () => root.unmount());

  const history = createRoot(container);
  await act(async () => {
    history.render(
      createElement(AssistantProse, {
        content: "First.\n<bubble/>\nSecond.\n<bubble/>\nThird.",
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
  await renderReplay("First.\n<bubble/>\n");
  await renderReplay("First.\n<bubble/>\nSecond.\n<bubble/>\nThird.");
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
    messages: new Map([["m-live", answer("First.\n<bubble/>\n", false)]])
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

  await publish("First.\n<bubble/>\nSecond.\n<bubble/>\n");
  expect(row()?.hasAttribute("data-out")).toBe(true);
  await act(async () => sleep(100));
  await publish("First.\n<bubble/>\nSecond.\n<bubble/>\nThird.", true);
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
