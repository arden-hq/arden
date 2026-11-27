import {
  INTERACTION_KIND,
  INTERACTION_KINDS,
  INTERACTION_OUTCOMES,
  INTERACTION_SOURCES,
  type InteractionKind
} from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"

export {
  INTERACTION_KINDS,
  INTERACTION_OUTCOMES,
  INTERACTION_SOURCES,
  type InteractionKind,
  type InteractionOutcome,
  type InteractionSource
} from "@arden-hq/std/message-vocabulary"

export const ACTOR_NAME = { unnamed: "unnamed", named: "named" } as const
export const INTERACTION_REFERENCE = {
  message: "message",
  run: "run",
  toolCall: "tool_call",
  workflow: "workflow"
} as const
export const SENDER_ADDRESS = { unaddressed: "unaddressed", addressed: "addressed" } as const
export const INTERACTION_PREVIEW = { unpreviewed: "unpreviewed", previewed: "previewed" } as const
export const SENDER_CAUSE = { untraced: "untraced", traced: "traced" } as const

export const InteractionActorSchema = Schema.Struct({
  source: Schema.Literals(INTERACTION_SOURCES),
  id: Schema.NonEmptyString,
  name: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(ACTOR_NAME.unnamed) }),
    Schema.Struct({ kind: Schema.Literal(ACTOR_NAME.named), text: Schema.String })
  ])
})

export const InteractionRecipientSchema = Schema.Struct({
  source: Schema.Literal("agent"),
  id: Schema.NonEmptyString
})

export const InteractionReferenceSchema = Schema.Struct({
  type: Schema.Literals(Object.values(INTERACTION_REFERENCE)),
  id: Schema.NonEmptyString
})

export const InteractionPreviewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(INTERACTION_PREVIEW.unpreviewed) }),
  Schema.Struct({ kind: Schema.Literal(INTERACTION_PREVIEW.previewed), text: Schema.String })
])

const senderFields = {
  from: InteractionActorSchema,
  to: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(SENDER_ADDRESS.unaddressed) }),
    Schema.Struct({
      kind: Schema.Literal(SENDER_ADDRESS.addressed),
      recipient: InteractionRecipientSchema
    })
  ]),
  preview: InteractionPreviewSchema,
  caused_by: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(SENDER_CAUSE.untraced) }),
    Schema.Struct({
      kind: Schema.Literal(SENDER_CAUSE.traced),
      reference: InteractionReferenceSchema
    })
  ])
}

const kinds = INTERACTION_KINDS.filter(
  (kind): kind is Exclude<InteractionKind, typeof INTERACTION_KIND.completion> =>
    kind !== INTERACTION_KIND.completion
)

export const interactionSenderFields = [
  { kind: Schema.Literals(kinds), ...senderFields },
  {
    kind: Schema.Literal(INTERACTION_KIND.completion),
    outcome: Schema.Literals(INTERACTION_OUTCOMES),
    ...senderFields
  }
] as const

export const InteractionSenderSchema = Schema.Union([
  Schema.Struct(interactionSenderFields[0]),
  Schema.Struct(interactionSenderFields[1])
])

export const InteractionSchema = Schema.Union([
  Schema.Struct({ ...interactionSenderFields[0], content: Schema.String }),
  Schema.Struct({ ...interactionSenderFields[1], content: Schema.String })
])

export const AgentResultSchema = Schema.Struct({
  session_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  content: Schema.String,
  preview: InteractionPreviewSchema
})

export type ActorName = typeof InteractionActorSchema.fields.name.Type
export type InteractionActor = typeof InteractionActorSchema.Type
export type InteractionRecipient = typeof InteractionRecipientSchema.Type
export type InteractionReferenceType =
  (typeof INTERACTION_REFERENCE)[keyof typeof INTERACTION_REFERENCE]
export type InteractionReference = typeof InteractionReferenceSchema.Type
export type SenderAddress = typeof senderFields.to.Type
export type InteractionPreview = typeof InteractionPreviewSchema.Type
export type SenderCause = typeof senderFields.caused_by.Type
export type InteractionSender = typeof InteractionSenderSchema.Type
export type Interaction = typeof InteractionSchema.Type
export type AgentResult = typeof AgentResultSchema.Type
