import { messageQuote } from "./message-quote.js"
import {
  COMMUNICATION_DOOR,
  UPDATE_WEIGHT,
  type ChatUpdate,
  type CommunicationDoor
} from "@arden-hq/protocol/chat"
import { Context, Effect, Option } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import type { RunDeliveryPayload } from "../deliveries/model.js"
import { STORE_REASON } from "../errors.js"
import { ATTENTION_VERDICT, type AttentionVerdict } from "../runs/outcome-verdict.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { SessionStoreError } from "../sessions/store.js"
import { arrivalHeadline, arrivalSource, doorRef } from "../transcript/chat-events.js"
import { makeUnitOfWork, UnitOfWork } from "../unit-of-work.js"
import { postQuietLine } from "./ending-arrival.js"
import type { EntityFact } from "./entity-events.js"
import { mainSpaceId } from "./main-space.js"
import { chatRow, type DestinationRow } from "./run-destination.js"
import { ensureSpaceConversationInTransaction } from "./space-conversation.js"
import { enqueueRunDelivery } from "./work-delivery-routing.js"

const OWNER_UPDATE_WEIGHT = { ...UPDATE_WEIGHT, quiet: "quiet" } as const

export type UpdateWeight = (typeof OWNER_UPDATE_WEIGHT)[keyof typeof OWNER_UPDATE_WEIGHT]

const UPDATE_FACT = { entity: "entity", tell: "tell", met: "met" } as const

export type UpdatePayload = Extract<RunDeliveryPayload, { readonly kind: "update" }>

export type UpdateFact =
  | { readonly kind: typeof UPDATE_FACT.entity; readonly fact: EntityFact; readonly shown: boolean }
  | { readonly kind: typeof UPDATE_FACT.tell; readonly shown: boolean }
  | { readonly kind: typeof UPDATE_FACT.met; readonly shown: boolean }

export const updateWeight = (fact: UpdateFact): UpdateWeight | undefined => {
  switch (fact.kind) {
    case UPDATE_FACT.entity:
      return entityWeight(fact.fact, fact.shown)
    case UPDATE_FACT.tell:
    case UPDATE_FACT.met:
      return fact.shown ? OWNER_UPDATE_WEIGHT.news : OWNER_UPDATE_WEIGHT.quiet
  }
}

export const entityWeight = (_fact: EntityFact, shown: boolean): UpdateWeight =>
  shown ? OWNER_UPDATE_WEIGHT.owed : OWNER_UPDATE_WEIGHT.quiet

const verdictOfWeight = (weight: UpdateWeight): AttentionVerdict =>
  weight === OWNER_UPDATE_WEIGHT.quiet
    ? { kind: ATTENTION_VERDICT.digest }
    : { kind: ATTENTION_VERDICT.interrupt, urgency: weight }

const spaceConversationDestination = Effect.fn("OwnerUpdate.spaceConversationDestination")(
  function* (
    sql: SqlClient.SqlClient,
    spaceId: string,
    sessionEvents: SessionLifecycleEvents["Service"] | undefined
  ) {
    const existing = yield* sql<{ readonly session_id: string }>`
      SELECT conversation.session_id
      FROM space_conversations AS conversation
      JOIN spaces AS space ON space.space_id = conversation.space_id
      WHERE conversation.space_id = ${spaceId} AND space.archived_at IS NULL
      LIMIT 1`
    const existingId = existing[0]?.session_id
    if (existingId !== undefined) return yield* chatRow(sql, existingId)
    if (sessionEvents === undefined) return undefined
    const unit = Option.getOrElse(
      Context.getOption(yield* Effect.context<never>(), UnitOfWork),
      () => makeUnitOfWork(() => Effect.void)
    )
    const ensuredId = yield* ensureSpaceConversationInTransaction({
      sql,
      sessionEvents,
      spaceId
    }).pipe(
      Effect.provideService(UnitOfWork, unit),
      Effect.catchIf(
        (error) => error instanceof SessionStoreError && error.reason === STORE_REASON.not_found,
        () => Effect.succeed(undefined)
      )
    )
    return ensuredId === undefined ? undefined : yield* chatRow(sql, ensuredId)
  }
)

const resolveDigestDestination = Effect.fn("OwnerUpdate.resolveDigestDestination")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly spaceId?: string | null | undefined
    readonly sessionEvents?: SessionLifecycleEvents["Service"] | undefined
  }
) {
  if (options.spaceId !== undefined && options.spaceId !== null) {
    const spaceTarget = yield* spaceConversationDestination(
      sql,
      options.spaceId,
      options.sessionEvents
    )
    if (spaceTarget !== undefined) return spaceTarget
  }
  const hasMain = yield* sql<{ readonly space_id: string }>`
    SELECT space_id FROM spaces WHERE kind = 'main' AND archived_at IS NULL LIMIT 1`
  if (hasMain.length === 0) return undefined
  const main = yield* mainSpaceId(sql)
  return yield* spaceConversationDestination(sql, main, options.sessionEvents)
})

export const deliverAttention = Effect.fn("OwnerUpdate.deliverAttention")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly verdict: AttentionVerdict
  readonly occurrenceKey: string
  readonly source: UpdatePayload["source"]
  readonly sourceRunId: string
  readonly sourceSessionRef: string
  readonly destination?: DestinationRow | undefined
  readonly spaceId?: string | null | undefined
  readonly sessionEvents?: SessionLifecycleEvents["Service"] | undefined
  readonly line: string
  readonly door: CommunicationDoor
  readonly event: ChatUpdate["event"]
  readonly occurredAt: string
}) {
  const { verdict, destination, spaceId, sessionEvents, ...told } = options
  switch (verdict.kind) {
    case ATTENTION_VERDICT.silent:
      return
    case ATTENTION_VERDICT.digest: {
      const target =
        destination ?? (yield* resolveDigestDestination(told.sql, { spaceId, sessionEvents }))
      if (target === undefined) return
      return yield* postQuietLine({ ...told, destination: target })
    }
    case ATTENTION_VERDICT.interrupt:
      if (destination === undefined) return
      yield* enqueueUpdate({ ...told, destination, weight: verdict.urgency })
  }
})

export const tellChat = Effect.fn("OwnerUpdate.tellChat")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly weight: UpdateWeight
  readonly occurrenceKey: string
  readonly source: UpdatePayload["source"]
  readonly sourceRunId: string
  readonly sourceSessionRef: string
  readonly destination?: DestinationRow | undefined
  readonly spaceId?: string | null | undefined
  readonly sessionEvents?: SessionLifecycleEvents["Service"] | undefined
  readonly line: string
  readonly door: CommunicationDoor
  readonly event: ChatUpdate["event"]
  readonly occurredAt: string
}) {
  const { weight, ...told } = options
  yield* deliverAttention({ ...told, verdict: verdictOfWeight(weight) })
})

const enqueueUpdate = Effect.fn("OwnerUpdate.enqueue")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly occurrenceKey: string
  readonly destination: DestinationRow
  readonly source: UpdatePayload["source"]
  readonly weight: ChatUpdate["weight"]
  readonly event: ChatUpdate["event"]
  readonly line: string
  readonly door: CommunicationDoor
  readonly occurredAt: string
}) {
  const { sql, door } = options
  const line = options.line.trim()
  if (line === "") return
  const update: ChatUpdate = {
    key: options.occurrenceKey,
    weight: options.weight,
    event: options.event,
    line,
    door
  }
  const taskItem =
    door.kind === COMMUNICATION_DOOR.task || door.kind === COMMUNICATION_DOOR.artifact
      ? door.item_id
      : undefined
  const stableKey =
    taskItem === undefined
      ? null
      : ((yield* sql<{ readonly stable_key: string | null }>`SELECT stable_key FROM space_tasks
          WHERE item_id = ${taskItem}`)[0]?.stable_key ?? null)
  const replyTo =
    taskItem !== undefined
      ? yield* originQuote(sql, taskItem, options.destination.session_id)
      : undefined
  yield* enqueueRunDelivery({
    sql,
    eventId: options.occurrenceKey,
    subject: options.event,
    body: `${arrivalHeadline({ event: update.event, source: arrivalSource(door), name: door.label })} (${doorRef(door, stableKey)})\n${line}`,
    payload: {
      kind: "update",
      sessionId: options.destination.session_id,
      source: options.source,
      update,
      ...(replyTo === undefined ? {} : { replyTo }),
      occurredAt: options.occurredAt
    },
    now: options.occurredAt
  })
})

const originQuote = Effect.fn("OwnerUpdate.originQuote")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  sessionId: string
) {
  const origin = (yield* sql<{ readonly message_id: string | null }>`
    SELECT task.origin_message_id AS message_id FROM space_tasks AS task
    WHERE task.item_id = ${itemId} AND EXISTS (SELECT 1 FROM space_task_sources AS source
      WHERE source.item_id = task.item_id AND json_extract(source.source, '$.kind') = 'chat'
        AND json_extract(source.source, '$.session_id') = ${sessionId})`)[0]
  if (origin === undefined || origin.message_id === null) return undefined
  return yield* messageQuote(sql, { sessionId, messageId: origin.message_id })
})
