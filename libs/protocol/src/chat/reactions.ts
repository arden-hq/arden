import { Schema } from "effect"

export const REACTION_ACTOR = { user: "user", assistant: "assistant" } as const
export type ReactionActor = (typeof REACTION_ACTOR)[keyof typeof REACTION_ACTOR]

export const REACTION_SENDER_ID = "reaction"

export const REACTION_WAKE = { none: "none", scheduled: "scheduled" } as const
export type ReactionWakeKind = (typeof REACTION_WAKE)[keyof typeof REACTION_WAKE]

const RGI_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v")
const MAX_REACTION_EMOJI_BYTES = 64
const utf8 = new TextEncoder()

export const normalizeReactionEmoji = (input: string): string | undefined => {
  const trimmed = input.trim()
  if (trimmed.length === 0 || utf8.encode(trimmed).length > MAX_REACTION_EMOJI_BYTES) {
    return undefined
  }
  if (RGI_EMOJI.test(trimmed)) return trimmed
  const withVariation = `${trimmed}\uFE0F`
  if (
    utf8.encode(withVariation).length <= MAX_REACTION_EMOJI_BYTES &&
    RGI_EMOJI.test(withVariation)
  ) {
    return withVariation
  }
  return undefined
}

export const ReactionEmojiSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    normalizeReactionEmoji(value) === undefined ? "Use one emoji, like 👍" : undefined
  )
)

export const MessageReactionSchema = Schema.Struct({
  actor: Schema.Literals([REACTION_ACTOR.user, REACTION_ACTOR.assistant] as const),
  emoji: Schema.String,
  updated_at: Schema.String
})
export type MessageReaction = typeof MessageReactionSchema.Type

export const SetMessageReactionRequestSchema = Schema.Struct({
  emoji: ReactionEmojiSchema
})
export type SetMessageReactionRequest = typeof SetMessageReactionRequestSchema.Type

export const ReactionWakeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(REACTION_WAKE.none) }),
  Schema.Struct({ kind: Schema.Literal(REACTION_WAKE.scheduled), at: Schema.String })
])
export type ReactionWake = typeof ReactionWakeSchema.Type

export const MessageReactionsResponseSchema = Schema.Struct({
  session_id: Schema.String,
  message_id: Schema.String,
  reactions: Schema.Array(MessageReactionSchema),
  wake: ReactionWakeSchema
})
export type MessageReactionsResponse = typeof MessageReactionsResponseSchema.Type
