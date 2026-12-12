import type { MessageReaction, ReactionWake } from "@arden-hq/protocol/chat"
import { Context, Effect, Schema } from "effect"
import { storeErrorFields } from "../errors.js"

export class MessageReactionStoreError extends Schema.TaggedError<MessageReactionStoreError>()(
  "MessageReactionStoreError",
  {
    ...storeErrorFields({
      operations: ["read", "set", "clear", "wake"],
      reasons: ["invalid", "not_found", "conflict", "corrupt", "storage"]
    }),
    sessionId: Schema.optionalKey(Schema.NonEmptyString)
  }
) {}

export interface MessageReactions {
  readonly sessionId: string
  readonly messageId: string
  readonly reactions: ReadonlyArray<MessageReaction>
  readonly wake: ReactionWake
}

export const NO_REPLY_TARGET = {
  message: "message",
  reaction: "reaction",
  commandLine: "command_line",
  none: "none"
} as const

export type NoReplyTarget =
  | { readonly kind: typeof NO_REPLY_TARGET.message; readonly messageId: string }
  | { readonly kind: typeof NO_REPLY_TARGET.reaction }
  | { readonly kind: typeof NO_REPLY_TARGET.commandLine }
  | { readonly kind: typeof NO_REPLY_TARGET.none }

export interface DueReactionWake {
  readonly sessionId: string
  readonly messageId: string
  readonly emoji: string
  readonly wakeKey: string
  readonly messageText: string | undefined
}

export interface DueReactionWakes {
  readonly due: ReadonlyArray<DueReactionWake>
  readonly nextDueAt: number | undefined
}

export class MessageReactionStore extends Context.Service<
  MessageReactionStore,
  {
    readonly setUser: (input: {
      readonly sessionId: string
      readonly messageId: string
      readonly emoji: string
      readonly wakeDelayMs: number
    }) => Effect.Effect<MessageReactions, MessageReactionStoreError>
    readonly clearUser: (input: {
      readonly sessionId: string
      readonly messageId: string
    }) => Effect.Effect<MessageReactions, MessageReactionStoreError>
    readonly noReplyTarget: (input: {
      readonly sessionId: string
      readonly runId: string
    }) => Effect.Effect<NoReplyTarget, MessageReactionStoreError>
    readonly setAssistant: (input: {
      readonly sessionId: string
      readonly messageId: string
      readonly emoji: string
    }) => Effect.Effect<MessageReactions, MessageReactionStoreError>
    readonly forMessages: (
      sessionId: string,
      messageIds: ReadonlyArray<string>
    ) => Effect.Effect<
      ReadonlyMap<string, ReadonlyArray<MessageReaction>>,
      MessageReactionStoreError
    >
    readonly dueWakes: (nowMs: number) => Effect.Effect<DueReactionWakes, MessageReactionStoreError>
    readonly settleWake: (input: {
      readonly sessionId: string
      readonly messageId: string
      readonly wakeKey: string
    }) => Effect.Effect<void, MessageReactionStoreError>
    readonly deferWake: (input: {
      readonly sessionId: string
      readonly messageId: string
      readonly wakeKey: string
      readonly dueAtMs: number
    }) => Effect.Effect<void, MessageReactionStoreError>
  }
>()("@arden-hq/server/persistence/reactions/MessageReactionStore") {}
