import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import type { Statement } from "effect/unstable/sql/Statement"
import { CommunicationArrivalSchema } from "@arden-hq/protocol/effect/chat"
import { Context, DateTime, Effect, Option, Schema } from "effect"
import { OwnerPresenceInputSchema } from "@arden-hq/protocol/effect/runs"
import { canonicalJson } from "@arden-hq/std/json"
import { cutText, foldSpace } from "@arden-hq/std/text"
import { sha256Hex } from "@arden-hq/std/hash"
import {
  type ChatUpdate,
  COMMUNICATION_DOOR,
  type CommunicationArrival,
  type CommunicationDoor
} from "@arden-hq/protocol/chat"

import type { RunDeliveryPayload, TellDeliveryMeta } from "../deliveries/model.js"
import type { SessionLifecycleEventError, SessionLifecycleEvents } from "../sessions/events.js"
import type { WorkOwner } from "./automation-rows.js"
import { ATTENTION_VERDICT, type AttentionVerdict } from "../runs/outcome-verdict.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { OwnerPresenceStore } from "../presence/store.js"
import { STORE_REASON } from "../errors.js"
import { SessionStoreError } from "../sessions/store.js"
import { WorkStoreError } from "../work/store.js"
import {
  allocateSequence,
  type CommunicationDeliveryPayload,
  communicationError
} from "./continuity.js"
import { arrivalHeadline, arrivalSource, doorRef } from "../transcript/chat-events.js"
import { chatRow, type DestinationRow } from "./run-context.js"
import { enqueueRunDelivery, workError } from "./work-records.js"
import { ensureSpaceConversationInTransaction } from "./space-jobs.js"
import { insertSession } from "./session-rows.js"
import { iso } from "../../runtime/clock.js"
import { mainSpaceId } from "./space-row.js"
import { makeUnitOfWork, UnitOfWork } from "../unit-of-work.js"
import { messageQuote } from "./turns.js"
import { namedPublicRef } from "../public-ref.js"
import { nextId, type PersistenceDeps } from "./deps.js"

export type ArrivalEvent = ChatUpdate["event"]

const LINE_LIMIT = 500

const arrivalLine = (text: string): string => cutText(foldSpace(text), LINE_LIMIT)

const postQuietLine = Effect.fn("EndingArrival.postQuietLine")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly occurrenceKey: string
  readonly sourceRunId: string
  readonly sourceSessionRef: string
  readonly destination: DestinationRow
  readonly line: string
  readonly door: CommunicationDoor
  readonly event: ArrivalEvent
  readonly occurredAt: string
  readonly tell?: TellDeliveryMeta | undefined
}) {
  const { sql, destination, event, occurredAt } = options
  const line = arrivalLine(options.line)
  if (line === "") return
  const deliveryId = sha256Hex(options.occurrenceKey)
  if (
    (yield* sql`SELECT 1 FROM automation_deliveries WHERE delivery_id = ${deliveryId}`).length > 0
  )
    return
  const sequence = yield* allocateSequence(sql)
  const draft = {
    arrival_id: deliveryId,
    occurrence_key: options.occurrenceKey,
    source_run_id: options.sourceRunId,
    source_session_ref: options.sourceSessionRef,
    destination_session_ref: destination.public_ref,
    source_sequence: sequence,
    occurred_at: occurredAt,
    line,
    door: options.door,
    event
  }
  const payloadHash = sha256Hex(canonicalJson(draft))
  const arrival: CommunicationArrival = yield* Schema.decodeUnknownEffect(
    CommunicationArrivalSchema
  )({
    ...draft,
    payload_hash: payloadHash
  }).pipe(
    Effect.mapError((cause) => communicationError("invalid", "Ending arrival is invalid", cause))
  )
  const payload: CommunicationDeliveryPayload = {
    kind: "communication",
    event,
    occurrenceKey: options.occurrenceKey,
    requestHash: payloadHash,
    payloadHash,
    sourceSequence: sequence,
    sourceRunId: options.sourceRunId,
    sourceSessionRef: options.sourceSessionRef,
    destinationSessionId: destination.session_id,
    destinationSpaceId: destination.space_id,
    visible: true,
    shown: false,
    ...(options.tell === undefined ? {} : { tell: options.tell }),
    arrival
  }
  yield* sql`INSERT INTO automation_deliveries (
      delivery_id, task_id, delivered_at, subject, body, payload, status, created_at,
      destinations, attempt_count, next_attempt_at, last_error, communication_sequence
    ) VALUES (
      ${deliveryId}, NULL, NULL, ${event}, ${arrival.line}, ${canonicalJson(payload)},
      'pending', ${occurredAt}, '[]', 0, NULL, NULL, ${sequence}
    ) ON CONFLICT(delivery_id) DO NOTHING`
  yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.communication)
})

export const taskDoor = (
  task: { readonly itemId: string; readonly taskRef: string },
  title: string
): CommunicationDoor => ({
  kind: "task",
  label: cutText(title, 160),
  item_id: task.itemId,
  href: `arden:task/${encodeURIComponent(task.taskRef)}`
})

const PRESENCE_LEASE_MS = 30_000

export const ownerPresentSql = (sql: SqlClient.SqlClient, at: string): Statement<Row> =>
  sql`EXISTS (SELECT 1 FROM owner_presence WHERE lease_until > ${at})`

export const makeOwnerPresenceStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): OwnerPresenceStore["Service"] => {
  const sql = writer.sql
  return OwnerPresenceStore.of({
    record: Effect.fn("OwnerPresenceStore.record")(function* (input) {
      const valid = yield* Schema.decodeUnknownEffect(OwnerPresenceInputSchema)(input).pipe(
        Effect.mapError((cause) => workError("invalid", "Invalid owner presence", cause))
      )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now)
            const clients = yield* sql<{
              readonly sequence: number
            }>`SELECT sequence FROM owner_presence WHERE client_id = ${valid.client_id}`
            if (clients[0] && clients[0].sequence >= valid.sequence) return
            const lease = valid.active ? iso(Date.parse(now) + PRESENCE_LEASE_MS) : now
            yield* sql`INSERT INTO owner_presence (client_id, sequence, last_seen_at, lease_until)
              VALUES (${valid.client_id}, ${valid.sequence}, ${valid.active ? now : null}, ${lease})
              ON CONFLICT(client_id) DO UPDATE SET sequence = excluded.sequence, lease_until = excluded.lease_until,
                last_seen_at = COALESCE(excluded.last_seen_at, owner_presence.last_seen_at)`
          })
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof WorkStoreError
              ? cause
              : workError("storage", "Could not update owner presence", cause)
          )
        )
    })
  })
}

export const attemptRunSessionId = (trunk: string, attemptId: number): string =>
  `${trunk}::i${attemptId}`

interface OwnerChats {
  readonly openChat: (chat: {
    readonly owner: WorkOwner
    readonly name: string
    readonly spaceId: string | null
    readonly model: string | null
    readonly now: string
  }) => Effect.Effect<string, SqlError | SessionLifecycleEventError, UnitOfWork>
  readonly isLiveChat: (sessionId: string) => Effect.Effect<boolean, SqlError>
}

export const makeOwnerChats = (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"]
): OwnerChats => {
  const openChat = Effect.fn("SqliteAutomationStore.openChat")(function* (chat: {
    readonly owner: WorkOwner
    readonly name: string
    readonly spaceId: string | null
    readonly model: string | null
    readonly now: string
  }) {
    const threadId = yield* nextId
    const { owner } = chat
    yield* insertSession({
      sql,
      session: {
        type: "channel",
        sessionId: threadId,
        publicRef: namedPublicRef(chat.name, threadId),
        startedAt: chat.now,
        name: chat.name,
        metadata: "{}",
        spaceId: chat.spaceId,
        chatModel: chat.model,
        originAutomationId: owner.key
      },
      lifecycle: {
        kind: "announce",
        events: sessionEvents,
        complete: sql`UPDATE scheduled_tasks SET thread_id = ${threadId}
                WHERE task_id = ${owner.key} AND purpose IN ('user_automation', 'system')`.pipe(
          Effect.asVoid
        )
      }
    })
    return threadId
  })

  const isLiveChat = Effect.fn("SqliteAutomationStore.isLiveChat")(function* (sessionId: string) {
    const live = yield* sql<{ readonly session_id: string }>`
      SELECT session_id FROM sessions
      WHERE session_id = ${sessionId} AND archived_at IS NULL
      LIMIT 1
    `
    return live.length > 0
  })

  return { openChat, isLiveChat }
}

export type UpdatePayload = Extract<RunDeliveryPayload, { readonly kind: "update" }>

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
  readonly tell?: TellDeliveryMeta | undefined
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
  readonly tell?: TellDeliveryMeta | undefined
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
      ...(options.tell === undefined ? {} : { tell: options.tell }),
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
