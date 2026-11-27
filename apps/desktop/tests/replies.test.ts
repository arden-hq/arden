import { expect, test } from "bun:test";
import { selectReplyIndex } from "@/stores/reply-index";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import { assistantRow, userRow } from "@/stores/ui-message";
import {
  firstMessageIdInSourceFocus,
  messageInSourceFocus
} from "@/domain/chat/messageSourceFocus";

const post = "Your passport appointment moved to Thursday.";
const POST_MESSAGE = "post-1";
const quote = [{ messageId: POST_MESSAGE, role: "assistant" as const, content: post }];

function byId(rows: UiMessage[]) {
  return {
    order: rows.map((row) => row.id),
    messages: new Map<string, UiMessage>(rows.map((row) => [row.id, row]))
  };
}

test("a post and a person's reply both carry the quote, and the original counts them", () => {
  const state = byId([
    assistantRow({
      id: "post-1",
      sourceMessageId: "post-1",
      turnId: "post-1",
      assistantPhase: "commentary",
      content: "Heads up."
    }),
    assistantRow({
      id: "post-1-text-2",
      sourceMessageId: "post-1",
      turnId: "post-1",
      assistantPhase: "final_answer",
      content: post
    }),
    userRow({ id: "u-1", turnId: "u-1", content: "put it in my calendar", replyTo: quote }),
    assistantRow({
      id: "post-2",
      sourceMessageId: "post-2",
      turnId: "post-2",
      content: "The fee is not paid yet.",
      replyTo: quote
    })
  ]);
  const second = state.messages.get("post-2");
  expect(second?.role === UI_ROLE.assistant ? second.replyTo?.[0]?.messageId : undefined).toBe(
    "post-1"
  );
  const index = selectReplyIndex(state);
  expect(index.replies.get("post-1")).toEqual(["u-1", "post-2"]);
  expect(index.lastRow.get("post-1")).toBe("post-1-text-2");
  expect(index.lastRow.get("post-1")).not.toBe("post-1");
});

test("a Task update's quote reaches the answer of its turn, and the hidden update does not count", () => {
  const updUpdate = {
    key: "ending:run:upd-1",
    weight: "news" as const,
    event: "finished" as const,
    line: "Task finished.",
    door: { kind: "task" as const, label: "Task", item_id: "upd-1", href: "arden:task/upd-1" }
  };
  const state = byId([
    assistantRow({ id: "post-1", turnId: "post-1", content: post }),
    userRow({
      id: "upd-1",
      turnId: "upd-1",
      content: "Task finished.",
      replyTo: quote,
      update: updUpdate
    }),
    assistantRow({
      id: "c-1",
      turnId: "upd-1",
      assistantPhase: "commentary",
      content: "Let me check the receipt."
    }),
    assistantRow({ id: "plain-1", turnId: "upd-1", content: "Checking." }),
    assistantRow({ id: "a-1", turnId: "upd-1", assistantPhase: "final_answer", content: "The fee is paid." })
  ]);
  const quotes = selectReplyIndex(state).quotes;
  expect(quotes.get("c-1")).toBeUndefined();
  expect(quotes.get("plain-1")).toBeUndefined();
  expect(quotes.get("a-1")?.[0]?.messageId).toBe("post-1");
  expect(selectReplyIndex(state).replies.get("post-1")).toEqual(["a-1"]);
});

test("a Task update's quote reaches its answer when the two load on different history pages", () => {
  const updUpdate = {
    key: "ending:run:upd-1",
    weight: "news" as const,
    event: "finished" as const,
    line: "Task finished.",
    door: { kind: "task" as const, label: "Task", item_id: "upd-1", href: "arden:task/upd-1" }
  };
  const older = byId([
    assistantRow({ id: "post-1", turnId: "post-1", content: post }),
    userRow({
      id: "upd-1",
      turnId: "upd-1",
      content: "Task finished.",
      replyTo: quote,
      update: updUpdate
    })
  ]);
  const newer = byId([
    assistantRow({ id: "a-1", turnId: "upd-1", assistantPhase: "final_answer", content: "The fee is paid." })
  ]);
  const alone = selectReplyIndex(newer);
  expect(alone.quotes.get("a-1")).toBeUndefined();
  const merged = {
    order: [...older.order, ...newer.order],
    messages: new Map([...older.messages, ...newer.messages])
  };
  const index = selectReplyIndex(merged);
  expect(index.quotes.get("a-1")?.[0]?.messageId).toBe("post-1");
  expect(index.replies.get("post-1")).toEqual(["a-1"]);
});

test("updates batched into one turn give its answer every quote they carry, once each", () => {
  const other = [{ messageId: "post-9", role: "assistant" as const, content: "The landlord wrote." }];
  const makeUpdate = (id: string, replyTo: typeof quote) =>
    userRow({
      id,
      turnId: "upd-a",
      content: "Task finished.",
      replyTo,
      update: {
        key: `ending:run:${id}`,
        weight: "news",
        event: "finished",
        line: "Task finished.",
        door: { kind: "task", label: "Task", item_id: id, href: `arden:task/${id}` }
      }
    });
  const state = byId([
    assistantRow({ id: "post-1", turnId: "post-1", content: post }),
    assistantRow({ id: "post-9", turnId: "post-9", content: "The landlord wrote." }),
    makeUpdate("upd-a", quote),
    makeUpdate("upd-b", other),
    makeUpdate("upd-c", quote),
    assistantRow({
      id: "answer",
      turnId: "upd-a",
      assistantPhase: "final_answer",
      content: "Both are handled."
    })
  ]);
  const index = selectReplyIndex(state);
  expect(index.quotes.get("answer")?.map((context) => context.messageId)).toEqual(["post-1", "post-9"]);
  expect(index.replies.get("post-1")).toEqual(["answer"]);
  expect(index.replies.get("post-9")).toEqual(["answer"]);
});

test("the replies panel lands on the row it names, not the first row of its message", () => {
  const messages = new Map([
    ["c", { sourceMessageId: "m" }],
    ["f", { sourceMessageId: "m" }]
  ]);
  const focus = { phase: "ready" as const, sessionId: "s", messageId: "m", rowId: "f", nonce: 1 };
  expect(firstMessageIdInSourceFocus(["c", "f"], messages, focus, "s")).toBe("f");
  expect(messageInSourceFocus("c", messages.get("c"), focus, "s")).toBe(false);
  expect(messageInSourceFocus("f", messages.get("f"), focus, "s")).toBe(true);
});
