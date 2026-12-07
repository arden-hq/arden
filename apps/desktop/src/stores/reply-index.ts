import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import { type State } from "@/stores/types";
import { isHiddenUserRow } from "@/stores/transcript-display";
import { turnAnswerId } from "@/domain/chat/turnAnswer";

type Quotes = ReadonlyArray<ChatReplyContext>;

export interface ReplyIndex {
  readonly quotes: ReadonlyMap<string, Quotes>;
}

type ReplySource = Pick<State, "order" | "messages">;

function drawsReply(message: UiMessage): boolean {
  if (message.role === UI_ROLE.assistant) return true;
  return message.role === UI_ROLE.user && !isHiddenUserRow(message);
}

function withQuotes(held: Quotes | undefined, added: Quotes): Quotes {
  const merged = [...(held ?? [])];
  for (const context of added)
    if (
      !merged.some(
        (seen) => seen.messageId === context.messageId && seen.content === context.content
      )
    )
      merged.push(context);
  return merged;
}

function updateQuotes(state: ReplySource): ReadonlyMap<string, Quotes> {
  const updates = new Map<string, Quotes>();
  const turns = new Map<string, string[]>();
  for (const id of state.order) {
    const message = state.messages.get(id);
    if (message === undefined || !message.turnId) continue;
    if (message.role === UI_ROLE.user && message.update !== null && message.replyTo)
      updates.set(message.turnId, withQuotes(updates.get(message.turnId), message.replyTo));
    const rows = turns.get(message.turnId) ?? [];
    rows.push(id);
    turns.set(message.turnId, rows);
  }
  const answers = new Map<string, Quotes>();
  for (const [turnId, quoted] of updates) {
    const answerId = turnAnswerId(turns.get(turnId) ?? [], (id) => state.messages.get(id));
    if (answerId !== null) answers.set(answerId, quoted);
  }
  return answers;
}

function ownQuotes(message: UiMessage): Quotes | undefined {
  if (message.role === UI_ROLE.user || message.role === UI_ROLE.assistant)
    return message.replyTo ?? undefined;
  return undefined;
}

function sameReplyFacts(left: UiMessage | undefined, right: UiMessage | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.role !== right.role) return false;
  if (left.role !== UI_ROLE.assistant || right.role !== UI_ROLE.assistant)
    return left.role !== UI_ROLE.user;
  return (
    left.replyTo === right.replyTo &&
    left.turnId === right.turnId &&
    left.assistantPhase === right.assistantPhase
  );
}

function sameReplySource(previous: ReplySource, next: ReplySource): boolean {
  if (previous.order !== next.order) return false;
  return next.order.every((id) => sameReplyFacts(previous.messages.get(id), next.messages.get(id)));
}

function buildReplyIndex(state: ReplySource): ReplyIndex {
  const inherited = updateQuotes(state);
  const quotes = new Map<string, Quotes>();
  for (const id of state.order) {
    const message = state.messages.get(id);
    if (message === undefined || !drawsReply(message)) continue;
    const quoted = ownQuotes(message) ?? inherited.get(id);
    if (quoted === undefined || quoted.length === 0) continue;
    quotes.set(id, quoted);
  }
  return { quotes };
}

let cached: { source: ReplySource; readonly index: ReplyIndex } | undefined;

export function selectReplyIndex(state: ReplySource): ReplyIndex {
  if (cached?.source.order === state.order && cached.source.messages === state.messages)
    return cached.index;
  const source = { order: state.order, messages: state.messages };
  if (cached !== undefined && sameReplySource(cached.source, source)) {
    cached.source = source;
    return cached.index;
  }
  cached = { source, index: buildReplyIndex(source) };
  return cached.index;
}
