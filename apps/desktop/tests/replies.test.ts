import { expect, test } from "bun:test";
import type { HistoryMessage } from "@arden-hq/protocol/chat";
import { rebuildTranscriptFromHistory } from "@/stores/transcript-history";
import { selectReplyIndex } from "@/stores/reply-index";
import type { UiMessage } from "@/stores/types";
import { contentExcerpt } from "@/features/chat/components/replyQuoteText";
import {
  firstMessageIdInSourceFocus,
  messageInSourceFocus
} from "@/domain/chat/messageSourceFocus";

const post = "Your passport appointment moved to Thursday.";
const quote = [{ message_id: "post-1", role: "assistant" as const, content: post }];
const said = (
  id: string,
  text: string,
  extra: { readonly turn_id?: string; readonly reply_to?: typeof quote } = {}
): HistoryMessage => ({
  message_id: id,
  role: "assistant",
  content: text,
  turn_id: id,
  created_at: "2026-10-04T12:40:00.000Z",
  output_parts: [{ type: "text", text, phase: "final_answer", source_index: 0 }],
  ...extra
});

function rebuilt(messages: HistoryMessage[]) {
  const rows = rebuildTranscriptFromHistory(messages);
  const map = new Map<string, UiMessage>(rows.map((row) => [row.id, row]));
  return { order: rows.map((row) => row.id), messages: map };
}

test("a post and a person's reply both carry the quote, and the original counts them", () => {
  const state = rebuilt([
    said("post-1", post),
    {
      message_id: "u-1",
      role: "user",
      content: "put it in my calendar",
      turn_id: "u-1",
      created_at: "2026-10-04T12:43:00.000Z",
      reply_to: quote
    },
    said("post-2", "The fee is not paid yet.", { reply_to: quote })
  ]);
  const second = state.messages.get("post-2");
  expect(second?.role === "assistant" ? second.replyTo?.[0]?.messageId : undefined).toBe("post-1");
  const index = selectReplyIndex(state);
  expect(index.replies.get("post-1")).toEqual(["u-1", "post-2"]);
  expect(index.lastRow.get("post-1")).toBe("post-1");
});

test("a Task update's quote reaches the answer of its turn, and the hidden update does not count", () => {
  const state = rebuilt([
    said("post-1", post),
    {
      message_id: "upd-1",
      role: "user",
      content: "Task finished.",
      turn_id: "upd-1",
      created_at: "2026-10-04T12:50:00.000Z",
      reply_to: quote,
      update: {
        key: "ending:run:r1",
        weight: "news",
        event: "done",
        line: "Task finished.",
        door: { kind: "task", item_id: "t-1" }
      }
    },
    {
      message_id: "c-1",
      role: "assistant",
      content: "Let me check the receipt.",
      turn_id: "upd-1",
      created_at: "2026-10-04T12:51:00.000Z",
      output_parts: [
        { type: "text", text: "Let me check the receipt.", phase: "commentary", source_index: 0 }
      ]
    },
    said("a-1", "The fee is paid.", { turn_id: "upd-1" })
  ]);
  const quotes = selectReplyIndex(state).quotes;
  expect(quotes.get("c-1")).toBeUndefined();
  expect(quotes.get("a-1")?.[0]?.messageId).toBe("post-1");
  expect(selectReplyIndex(state).replies.get("post-1")).toEqual(["a-1"]);
});

test("a Task update's quote reaches its answer when the two load on different history pages", () => {
  const update: HistoryMessage = {
    message_id: "upd-1",
    role: "user",
    content: "Task finished.",
    turn_id: "upd-1",
    created_at: "2026-10-04T12:50:00.000Z",
    reply_to: quote,
    update: {
      key: "ending:run:r1",
      weight: "news",
      event: "done",
      line: "Task finished.",
      door: { kind: "task", item_id: "t-1" }
    }
  };
  const older = rebuilt([said("post-1", post), update]);
  const newer = rebuilt([said("a-1", "The fee is paid.", { turn_id: "upd-1" })]);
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

test("a reply with only attachments still has words to show and read", () => {
  expect(contentExcerpt("", 1)).toBe("Image");
  expect(contentExcerpt("", 2)).toBe("2 images");
  expect(contentExcerpt("Call the bank", 1)).toBe("Call the bank");
});

test("a Task update's quote lands on its turn's marked answer, not an earlier unphased reply", () => {
  const update: HistoryMessage = {
    message_id: "upd-2",
    role: "user",
    content: "Task finished.",
    turn_id: "upd-2",
    created_at: "2026-10-04T12:50:00.000Z",
    reply_to: quote,
    update: {
      key: "ending:run:r2",
      weight: "news",
      event: "done",
      line: "Task finished.",
      door: { kind: "task", item_id: "t-2" }
    }
  };
  const state = rebuilt([
    said("post-1", post),
    update,
    {
      message_id: "plain-1",
      role: "assistant",
      content: "Checking.",
      turn_id: "upd-2",
      created_at: "2026-10-04T12:51:00.000Z"
    },
    said("final-1", "Paid.", { turn_id: "upd-2" })
  ]);
  const quotes = selectReplyIndex(state).quotes;
  expect(quotes.get("plain-1")).toBeUndefined();
  expect(quotes.get("final-1")?.[0]?.messageId).toBe("post-1");
});

const updateQuoting = (id: string, quoted: typeof quote): HistoryMessage => ({
  message_id: id,
  role: "user",
  content: "Task finished.",
  turn_id: "batch",
  created_at: "2026-10-04T12:50:00.000Z",
  reply_to: quoted,
  update: {
    key: `ending:run:${id}`,
    weight: "news",
    event: "done",
    line: "Task finished.",
    door: { kind: "task", item_id: id }
  }
});

test("updates batched into one turn give its answer every quote they carry, once each", () => {
  const other = [{ message_id: "post-9", role: "assistant" as const, content: "The landlord wrote." }];
  const state = rebuilt([
    said("post-1", post),
    said("post-9", "The landlord wrote."),
    { ...updateQuoting("upd-a", quote), turn_id: "upd-a" },
    { ...updateQuoting("upd-b", other), turn_id: "upd-a" },
    { ...updateQuoting("upd-c", quote), turn_id: "upd-a" },
    said("answer", "Both are handled.", { turn_id: "upd-a" })
  ]);
  const index = selectReplyIndex(state);
  expect(index.quotes.get("answer")?.map((context) => context.messageId)).toEqual(["post-1", "post-9"]);
  expect(index.replies.get("post-1")).toEqual(["answer"]);
  expect(index.replies.get("post-9")).toEqual(["answer"]);
});

test("streaming text into a row keeps the reply index instead of rebuilding it", () => {
  const state = rebuilt([said("post-1", post), said("post-2", "Fee due.", { reply_to: quote })]);
  const before = selectReplyIndex(state);
  const row = state.messages.get("post-2");
  if (row === undefined) throw new Error("missing row");
  const streamed = new Map(state.messages).set("post-2", { ...row, content: "Fee due today." });
  expect(selectReplyIndex({ order: state.order, messages: streamed })).toBe(before);
});

test("the replies panel lands on the row it names, not the first row of its message", () => {
  const messages = new Map([
    ["c", { sourceMessageId: "m" }],
    ["f", { sourceMessageId: "m" }]
  ]);
  const focus = { phase: "ready" as const, sessionId: "s", messageStartId: "m", rowId: "f", nonce: 1 };
  expect(firstMessageIdInSourceFocus(["c", "f"], messages, focus, "s")).toBe("f");
  expect(messageInSourceFocus("c", messages.get("c"), focus, "s")).toBe(false);
  expect(messageInSourceFocus("f", messages.get("f"), focus, "s")).toBe(true);
});
