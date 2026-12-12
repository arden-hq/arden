import {
  REACTION_ACTOR,
  type MessageReaction,
  type MessageReactionsResponse,
  type ReactionActor
} from "@arden-hq/protocol/chat";
import { clearMessageReaction, setMessageReaction } from "@/api/chat";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { SESSION_TYPE } from "@arden-hq/protocol/sessions";
import { useStore } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { ownerReactions, reactionOwnerId } from "@/stores/reaction-holder";
import { selectSettledSession } from "@/stores/session-sets";
import type { State } from "@/stores/types";

export interface ReactionApi {
  readonly set: (
    sessionId: string,
    messageId: string,
    emoji: string
  ) => Promise<MessageReactionsResponse>;
  readonly clear: (sessionId: string, messageId: string) => Promise<MessageReactionsResponse>;
}

const reactionApi: ReactionApi = { set: setMessageReaction, clear: clearMessageReaction };

export function reactionPillLabel(reaction: MessageReaction): string {
  return reaction.actor === REACTION_ACTOR.user
    ? `You reacted with ${reaction.emoji}`
    : `Arden reacted with ${reaction.emoji}`;
}

function reactionBy(
  reactions: ReadonlyArray<MessageReaction>,
  actor: ReactionActor
): MessageReaction | undefined {
  return reactions.find((reaction) => reaction.actor === actor);
}

type ReactionState = Pick<State, "currentSessionId" | "sessions" | "order" | "messages">;

function reactionTargetOf(state: ReactionState, id: string): string | undefined {
  const message = state.messages.get(id);
  return selectSettledSession(state)?.session_type === SESSION_TYPE.chat &&
    message?.role === UI_ROLE.assistant &&
    message.sourceMessageId !== null &&
    message.content.trim().length > 0
    ? reactionOwnerId(message)
    : undefined;
}

export function canReactTo(state: ReactionState, id: string): boolean {
  return reactionTargetOf(state, id) !== undefined;
}

export function useOwnReaction(id: string, enabled: boolean): string | undefined {
  return useStore((s) => {
    const owner = enabled ? reactionTargetOf(s, id) : undefined;
    return owner === undefined
      ? undefined
      : reactionBy(ownerReactions(s, owner), REACTION_ACTOR.user)?.emoji;
  });
}

function withUserReaction(
  reactions: ReadonlyArray<MessageReaction>,
  next: MessageReaction | undefined
): ReadonlyArray<MessageReaction> {
  const others = reactions.filter((reaction) => reaction.actor !== REACTION_ACTOR.user);
  return next === undefined ? others : [...others, next];
}

interface ReactionWrites {
  confirmed: MessageReaction | undefined;
  latest: number;
  tail: Promise<void>;
}

const writes = new Map<string, ReactionWrites>();
let requests = 0;

export async function reactToMessage(
  id: string,
  emoji: string,
  api: ReactionApi = reactionApi
): Promise<void> {
  const state = useStore.getState();
  const sessionId = state.currentSessionId;
  const owner = reactionTargetOf(state, id);
  if (sessionId === null || owner === undefined) return;
  const shown = reactionBy(ownerReactions(state, owner), REACTION_ACTOR.user);
  const clearing = shown?.emoji === emoji;
  const key = `${sessionId}\n${owner}`;
  const queued = writes.get(key);
  const held = queued ?? { confirmed: shown, latest: 0, tail: Promise.resolve() };
  writes.set(key, held);
  requests += 1;
  const request = requests;
  held.latest = request;
  const showUserReaction = (next: MessageReaction | undefined) => {
    const store = useStore.getState();
    store.setMessageReactions(
      sessionId,
      owner,
      withUserReaction(ownerReactions(store, owner), next)
    );
  };
  showUserReaction(
    clearing
      ? undefined
      : { actor: REACTION_ACTOR.user, emoji, updated_at: new Date().toISOString() }
  );
  const save = async () => {
    try {
      const response = clearing
        ? await api.clear(sessionId, owner)
        : await api.set(sessionId, owner, emoji);
      held.confirmed = reactionBy(response.reactions, REACTION_ACTOR.user);
      if (held.latest === request)
        useStore.getState().setMessageReactions(sessionId, owner, response.reactions);
    } catch (error) {
      if (held.latest !== request) return;
      showUserReaction(held.confirmed);
      showNotice(
        {
          title: "Couldn’t save reaction",
          detail: reportActionFailure("Message reaction", error, { context: { sessionId } }),
          status: { word: "failed", tone: "danger" }
        },
        `reaction-failed:${owner}`
      );
    }
  };
  held.tail = queued === undefined ? save() : held.tail.then(save);
  await held.tail;
  if (held.latest === request && writes.get(key) === held) writes.delete(key);
}
