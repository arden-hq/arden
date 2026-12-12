import type { MessageReaction } from "@arden-hq/protocol/chat";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";

type ReactionSource = {
  readonly order: ReadonlyArray<string>;
  readonly messages: ReadonlyMap<string, UiMessage>;
};

const NO_REACTIONS: ReadonlyArray<MessageReaction> = [];

export function reactionsOf(message: UiMessage | undefined): ReadonlyArray<MessageReaction> {
  return message?.role === UI_ROLE.user || message?.role === UI_ROLE.assistant
    ? message.reactions
    : NO_REACTIONS;
}

export function reactionOwnerId(message: UiMessage | undefined): string | undefined {
  if (message?.role === UI_ROLE.assistant)
    return message.reactionMessageId ?? message.sourceMessageId ?? message.id;
  return message?.role === UI_ROLE.user ? (message.sourceMessageId ?? message.id) : undefined;
}

function reactionRows(state: ReactionSource, ownerId: string): ReadonlyArray<string> {
  return state.order.filter((id) => reactionOwnerId(state.messages.get(id)) === ownerId);
}

function reactionHolder(state: ReactionSource, rows: ReadonlyArray<string>): string | undefined {
  return rows.findLast((id) => state.messages.get(id)?.content.trim()) ?? rows.at(-1);
}

export function ownerReactions(
  state: ReactionSource,
  ownerId: string
): ReadonlyArray<MessageReaction> {
  const rows = reactionRows(state, ownerId);
  const holder = reactionHolder(state, rows);
  const held = reactionsOf(holder === undefined ? undefined : state.messages.get(holder));
  if (held.length > 0) return held;
  for (const id of rows) {
    const reactions = reactionsOf(state.messages.get(id));
    if (reactions.length > 0) return reactions;
  }
  return NO_REACTIONS;
}

export function reactedRows(
  state: ReactionSource,
  ownerId: string,
  reactions: ReadonlyArray<MessageReaction>
): ReadonlyArray<UiMessage> {
  const rows = reactionRows(state, ownerId);
  const holder = reactionHolder(state, rows);
  return rows.flatMap((id) => {
    const row = state.messages.get(id);
    if (row?.role !== UI_ROLE.user && row?.role !== UI_ROLE.assistant) return [];
    const next = id === holder ? reactions : NO_REACTIONS;
    return sameReactions(row.reactions, next) ? [] : [{ ...row, reactions: next }];
  });
}

function sameReactions(
  a: ReadonlyArray<MessageReaction>,
  b: ReadonlyArray<MessageReaction>
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (r, i) =>
        r.actor === b[i]?.actor && r.emoji === b[i]?.emoji && r.updated_at === b[i]?.updated_at
    )
  );
}
