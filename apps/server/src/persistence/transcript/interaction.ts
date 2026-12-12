import type { InteractionKind } from "@arden-hq/loop"
import {
  ACTOR_NAME,
  INTERACTION_PREVIEW,
  REACTION_SENDER_ID,
  RUN_CAUSE,
  SENDER_ADDRESS,
  SENDER_CAUSE,
  type AgentResult,
  type InteractionPreview,
  type InteractionSender,
  type RunCause
} from "@arden-hq/protocol/chat"
import {
  INTERACTION_KIND,
  INTERACTION_KINDS,
  INTERACTION_OUTCOMES,
  INTERACTION_SOURCE,
  INTERACTION_SOURCES,
  ROLE
} from "@arden-hq/std/message-vocabulary"
import { Option, Schema } from "effect"
import { evidenceText } from "./content.js"

const S = Schema
const Opt = S.optionalKey

export const StoredActorSchema = S.Struct({
  source: S.Literals(INTERACTION_SOURCES),
  id: S.NonEmptyString,
  name: Opt(S.String)
})
export const StoredRecipientSchema = S.Struct({ source: S.Literal("agent"), id: S.NonEmptyString })
export const StoredReferenceSchema = S.Struct({
  type: S.Literals(["message", "run", "tool_call", "workflow"] as const),
  id: S.NonEmptyString
})

const fields = {
  from: StoredActorSchema,
  to: Opt(StoredRecipientSchema),
  preview: Opt(S.String),
  caused_by: Opt(StoredReferenceSchema)
}
const nonCompletionKinds = INTERACTION_KINDS.filter(
  (k): k is Exclude<InteractionKind, "completion"> => k !== INTERACTION_KIND.completion
)

export const StoredInteractionSenderSchema = S.Union([
  S.Struct({ kind: S.Literals(nonCompletionKinds), ...fields }),
  S.Struct({
    kind: S.Literal(INTERACTION_KIND.completion),
    outcome: S.Literals(INTERACTION_OUTCOMES),
    ...fields
  })
])
export type StoredInteractionSender = typeof StoredInteractionSenderSchema.Type
export type StoredInteraction = StoredInteractionSender & { readonly content: string }

export const StoredAgentResultSchema = S.Struct({
  session_id: S.NonEmptyString,
  name: S.NonEmptyString,
  content: S.String,
  preview: Opt(S.String)
})
export type StoredAgentResult = typeof StoredAgentResultSchema.Type

export const interactionPreview = (text: string | null | undefined): InteractionPreview =>
  text == null
    ? { kind: INTERACTION_PREVIEW.unpreviewed }
    : { kind: INTERACTION_PREVIEW.previewed, text }

export const wireSender = (s: StoredInteractionSender): InteractionSender => {
  const shared = {
    from: {
      source: s.from.source,
      id: s.from.id,
      name:
        s.from.name === undefined
          ? { kind: ACTOR_NAME.unnamed }
          : { kind: ACTOR_NAME.named, text: s.from.name }
    },
    to:
      s.to === undefined
        ? { kind: SENDER_ADDRESS.unaddressed }
        : { kind: SENDER_ADDRESS.addressed, recipient: s.to },
    preview: interactionPreview(s.preview),
    caused_by:
      s.caused_by === undefined
        ? { kind: SENDER_CAUSE.untraced }
        : { kind: SENDER_CAUSE.traced, reference: s.caused_by }
  } as const
  return s.kind === INTERACTION_KIND.completion
    ? { ...shared, kind: s.kind, outcome: s.outcome }
    : { ...shared, kind: s.kind }
}

export const wireAgentResult = (r: StoredAgentResult): AgentResult => ({
  session_id: r.session_id,
  name: r.name,
  content: r.content,
  preview: interactionPreview(r.preview)
})

const decodeSender = S.decodeUnknownOption(StoredInteractionSenderSchema)

export const senderOf = (m: {
  readonly role: string
  readonly content?: unknown
}): StoredInteractionSender | undefined =>
  m.role === ROLE.interaction ? Option.getOrUndefined(decodeSender(m)) : undefined

export const REACTION_WAKE_SENDER = {
  source: INTERACTION_SOURCE.harness,
  id: REACTION_SENDER_ID
} as const

export const isReactionWake = (m: {
  readonly role: string
  readonly content?: unknown
}): boolean => {
  const sender = senderOf(m)
  return (
    sender !== undefined &&
    sender.from.source === REACTION_WAKE_SENDER.source &&
    sender.from.id === REACTION_WAKE_SENDER.id
  )
}

export const wireSenderOf = (m: {
  readonly role: string
  readonly content?: unknown
}): InteractionSender | undefined => {
  const s = senderOf(m)
  return s === undefined ? undefined : wireSender(s)
}

export const startedBy = (
  sender: StoredInteractionSender | undefined,
  content: unknown
): ReadonlyArray<RunCause> =>
  sender === undefined
    ? []
    : [
        {
          kind: RUN_CAUSE.interaction,
          interaction: { ...wireSender(sender), content: evidenceText(content) }
        }
      ]

export const storedSender = (s: StoredInteractionSender): StoredInteractionSender => {
  const base = {
    from: {
      source: s.from.source,
      id: s.from.id,
      ...(s.from.name === undefined ? {} : { name: s.from.name })
    },
    ...(s.to === undefined ? {} : { to: { source: s.to.source, id: s.to.id } }),
    ...(s.preview === undefined ? {} : { preview: s.preview }),
    ...(s.caused_by === undefined
      ? {}
      : { caused_by: { type: s.caused_by.type, id: s.caused_by.id } })
  }
  return s.kind === INTERACTION_KIND.completion
    ? { ...base, kind: s.kind, outcome: s.outcome }
    : { ...base, kind: s.kind }
}
