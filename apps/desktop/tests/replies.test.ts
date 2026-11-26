import { expect, test } from "bun:test";
import type {
  HistoryAssistantMessage,
  HistoryInteractionMessage,
  HistoryMessage,
  HistoryUserMessage,
  QuotedMessage
} from "@arden-hq/protocol/chat";
import { rebuildTranscriptFromHistory } from "@/stores/transcript-history";
import { selectReplyIndex } from "@/stores/reply-index";
import type { UiMessage } from "@/stores/message-types";
import {
  firstMessageIdInSourceFocus,
  messageInSourceFocus
} from "@/domain/chat/messageSourceFocus";

import { UI_ROLE } from "@/stores/message-types";


const post = "Your passport appointment moved to Thursday.";
const POST_MESSAGE = "post-1";
const quote: QuotedMessage[] = [{ message_id: POST_MESSAGE, role: "assistant", content: post }];

let nextSeq = 0;
const base = (
  id: string,
  content: string,
  turnId: string,
  createdAt: string,
  replyTo: ReadonlyArray<QuotedMessage>
) => ({
  message_id: id,
  turn_id: turnId,
  content,
  seq: ++nextSeq,
  created_at: createdAt,
  client: { kind: "untracked" },
  applied: { kind: "unstamped" },
  context: [],
  reply_to: replyTo,
  compact: false
}) as const;

const assistantMessage = (
  id: string,
  text: string,
  fields: Partial<HistoryAssistantMessage> & {
    readonly turn_id?: string;
    readonly created_at?: string;
    readonly reply_to?: ReadonlyArray<QuotedMessage>;
  } = {}
): HistoryAssistantMessage => ({
  ...base(
    id,
    text,
    fields.turn_id ?? id,
    fields.created_at ?? "2026-10-04T12:40:00.000Z",
    fields.reply_to ?? []
  ),
  role: "assistant",
  tool_calls: [],
  output_parts: [{ type: "text", text, phase: "final_answer", source_index: 0 }],
  reasoning: { kind: "none" },
  automation: { kind: "none" },
  ...fields
});

const said = (
  id: string,
  text: string,
  extra: { readonly turn_id?: string; readonly reply_to?: ReadonlyArray<QuotedMessage> } = {}
): HistoryMessage => assistantMessage(id, text, extra);

const userMessage = (
  id: string,
  content: string,
  createdAt: string,
  replyTo: ReadonlyArray<QuotedMessage>
): HistoryUserMessage => ({
  ...base(id, content, id, createdAt, replyTo),
  role: "user",
  images: [],
  question_answer: { kind: "none" },
  sent_from: { kind: "typed" },
  forwarded_from: { kind: "original" }
});

const taskUpdate = (
  id: string,
  createdAt: string,
  replyTo: ReadonlyArray<QuotedMessage>,
  turnId: string = id
): HistoryInteractionMessage => ({
  ...base(id, "Task finished.", turnId, createdAt, replyTo),
  role: "interaction",
  from: { source: "harness", id: "notice", name: { kind: "unnamed" } },
  to: { kind: "unaddressed" },
  preview: { kind: "unpreviewed" },
  caused_by: { kind: "untraced" },
  kind: "event",
  forwarded_from: { kind: "original" },
  from_chat: { kind: "direct" },
  connection: { kind: "none" },
  communication: { kind: "none" },
  update: {
    kind: "update",
    update: {
      key: `ending:run:${id}`,
      weight: "news",
      event: "finished",
      line: "Task finished.",
      door: { kind: "task", label: "Task", item_id: id, href: `/tasks/${id}` }
    }
  },
  agent_result: { kind: "none" },
  automation: { kind: "none" }
});

function rebuilt(messages: HistoryMessage[]) {
  const rows = rebuildTranscriptFromHistory(messages, {
    activeRunId: null,
    activeTurnId: null,
    isNewestPage: true,
    waitingToolCallIds: new Set(),
    boundaries: []
  });
  const map = new Map<string, UiMessage>(rows.map((row) => [row.id, row]));
  return { order: rows.map((row) => row.id), messages: map };
}

test("a post and a person's reply both carry the quote, and the original counts them", () => {
  const twoParts = assistantMessage("post-1", post, {
    output_parts: [
      { type: "text", text: "Heads up.", phase: "commentary", source_index: 0 },
      { type: "text", text: post, phase: "final_answer", source_index: 1 }
    ]
  });
  const state = rebuilt([
    twoParts,
    userMessage("u-1", "put it in my calendar", "2026-10-04T12:43:00.000Z", quote),
    said("post-2", "The fee is not paid yet.", { reply_to: quote })
  ]);
  const second = state.messages.get("post-2");
  expect(second?.role === UI_ROLE.assistant ? second.replyTo?.[0]?.messageId : undefined).toBe("post-1");
  const index = selectReplyIndex(state);
  expect(index.replies.get("post-1")).toEqual(["u-1", "post-2"]);
  expect(index.lastRow.get("post-1")).toBe(state.order.filter((row) => state.messages.get(row)?.sourceMessageId === POST_MESSAGE).at(-1));
  expect(index.lastRow.get("post-1")).not.toBe("post-1");
});

test("a Task update's quote reaches the answer of its turn, and the hidden update does not count", () => {
  const state = rebuilt([
    said("post-1", post),
    taskUpdate("upd-1", "2026-10-04T12:50:00.000Z", quote),
    assistantMessage("c-1", "Let me check the receipt.", {
      turn_id: "upd-1",
      created_at: "2026-10-04T12:51:00.000Z",
      output_parts: [
        { type: "text", text: "Let me check the receipt.", phase: "commentary", source_index: 0 }
      ]
    }),
    assistantMessage("plain-1", "Checking.", {
      turn_id: "upd-1",
      created_at: "2026-10-04T12:50:30.000Z",
      output_parts: []
    }),
    said("a-1", "The fee is paid.", { turn_id: "upd-1" })
  ]);
  const quotes = selectReplyIndex(state).quotes;
  expect(quotes.get("c-1")).toBeUndefined();
  expect(quotes.get("plain-1")).toBeUndefined();
  expect(quotes.get("a-1")?.[0]?.messageId).toBe("post-1");
  expect(selectReplyIndex(state).replies.get("post-1")).toEqual(["a-1"]);
});

test("a Task update's quote reaches its answer when the two load on different history pages", () => {
  const update = taskUpdate("upd-1", "2026-10-04T12:50:00.000Z", quote);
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

const updateQuoting = (id: string, quoted: typeof quote): HistoryMessage =>
  taskUpdate(id, "2026-10-04T12:50:00.000Z", quoted, "batch");

test("updates batched into one turn give its answer every quote they carry, once each", () => {
  const other: QuotedMessage[] = [{ message_id: "post-9", role: "assistant", content: "The landlord wrote." }];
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
