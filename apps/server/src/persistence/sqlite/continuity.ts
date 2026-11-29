import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type {
  CommunicationArrival,
  CommunicationDoor,
  CommunicationEnvelope
} from "@arden-hq/protocol/chat"
import type { SqlClient } from "effect/unstable/sql"
import { Clock, DateTime, Effect, Schema } from "effect"
import { CommunicationEnvelopeSchema } from "@arden-hq/protocol/effect/chat"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import {
  RENDERED_CONTINUITY_RECORD,
  SEEN_ACKNOWLEDGEMENT
} from "@arden-hq/protocol/spaces/continuity"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { canonicalJson } from "@arden-hq/std/json"
import { journalRecordsSql } from "@arden-hq/journal/effect"
import { parseJsonText } from "@arden-hq/protocol/common"
import { sha256Hex } from "@arden-hq/std/hash"

import type { PersistenceDeps } from "./deps.js"
import type { RunContext } from "../runs/stored-context.js"
import type { TellDeliveryMeta } from "../deliveries/model.js"
import { CommunicationStore, CommunicationStoreError } from "../continuity/store.js"
import { SESSION_LIFECYCLE_STREAM_ID, type SessionLifecycleEvents } from "../sessions/events.js"
import { chatHref } from "../../sessions/chat-href.js"
import { iso } from "../../runtime/clock.js"
import { nextPendingAttemptAt } from "./delivery-due.js"
import { hideFromActiveContext, liftChat } from "./session-rows.js"
import { messageAuthor, StoredMessageEnvelopeSchema } from "../transcript/model.js"
import { nextOutboxRetry, OUTBOX_RETRY_DECISION } from "../../runtime/outbox.js"

export interface SourceRunRow {
  readonly run_id: string
  readonly session_id: string
  readonly source_ref: string
  readonly source_name: string | null
  readonly status: string
  readonly context_json: string
}

export const communicationError = (
  reason: "invalid" | "not_found" | "conflict" | "storage",
  message: string,
  cause?: unknown
): CommunicationStoreError =>
  new CommunicationStoreError({ reason, message, ...(cause === undefined ? {} : { cause }) })

export const runDoor = Effect.fn(function* (
  sql: SqlClient.SqlClient,
  label: string,
  source: SourceRunRow,
  context: RunContext
) {
  const href = chatHref({ publicRef: source.source_ref })
  const owner = context.belongs_to ?? context.origin
  const automation =
    owner.kind === RUN_ORIGIN.automation
      ? (yield* sql<{ readonly name: string; readonly automation_ref: string }>`
          SELECT name, automation_ref FROM scheduled_tasks WHERE task_id = ${owner.automation_id}`)[0]
      : undefined
  return automation === undefined
    ? ({
        kind: "run",
        label,
        run_id: source.run_id,
        session_ref: source.source_ref,
        href
      } satisfies CommunicationDoor)
    : ({
        kind: "automation_run",
        label: automation.name.trim().slice(0, 160),
        automation_ref: automation.automation_ref,
        run_id: source.run_id,
        session_ref: source.source_ref,
        href
      } satisfies CommunicationDoor)
})

export interface CommunicationDeliveryPayload {
  readonly kind: "communication"
  readonly event:
    | "finished"
    | "blocked"
    | "needs_you"
    | "failed"
    | "paused"
    | "told"
    | "met"
    | "no_change"
  readonly occurrenceKey: string
  readonly requestHash: string
  readonly payloadHash: string
  readonly sourceSequence: number
  readonly sourceRunId: string
  readonly sourceSessionRef: string
  readonly destinationSessionId: string
  readonly destinationSpaceId: string | null
  readonly visible: boolean
  readonly shown?: boolean
  readonly tell?: TellDeliveryMeta
  readonly arrival?: CommunicationArrival
  readonly evidence?: string
}

export const allocateSequence = Effect.fn(function* (sql: SqlClient.SqlClient) {
  const [row] = yield* sql<{ readonly sequence: number }>`
    UPDATE communication_sequence_clock SET current_sequence = current_sequence + 1
    WHERE singleton_id = 1 RETURNING current_sequence AS sequence`
  if (row === undefined)
    return yield* communicationError("storage", "Communication clock is unavailable")
  return row.sequence
})

const writeCommunicationEnvelopeInTransaction = Effect.fn(
  "SqliteTranscript.writeCommunicationEnvelope"
)(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: Pick<
    SessionLifecycleEvents["Service"],
    "appendEventInTransaction" | "appendInTransaction"
  >
  readonly sessionId: string
  readonly messageId: string
  readonly envelope: CommunicationEnvelope
  readonly createdAt: string
  readonly replace: boolean
  readonly quiet: boolean
}) {
  const { sql, sessionEvents, sessionId, messageId, createdAt, quiet } = options
  const communication = yield* Schema.decodeUnknownEffect(CommunicationEnvelopeSchema)(
    options.envelope
  )
  const message = yield* Schema.decodeUnknownEffect(StoredMessageEnvelopeSchema)({
    message_id: messageId,
    turn_id: messageId,
    role: ROLE.interaction,
    from: { source: INTERACTION_SOURCE.harness, id: "communication" },
    kind: INTERACTION_KIND.event,
    content: "",
    communication,
    created_at: createdAt
  })
  const messageJson = JSON.stringify(message)
  const [stored] = yield* sql<{ readonly message_json: string; readonly seq: number }>`
    SELECT message_json, seq FROM session_messages
    WHERE session_id = ${sessionId} AND message_id = ${messageId}`
  if (stored !== undefined) {
    if (stored.message_json === messageJson) return "unchanged" as const
    if (!options.replace) throw new Error("Static communication message identity changed")
    yield* sql`UPDATE session_messages
      SET message_json = ${messageJson}, created_at = ${createdAt}, search_text = NULL
      WHERE session_id = ${sessionId} AND message_id = ${messageId}`
    yield* sql`UPDATE session_turns SET started_at = ${createdAt}, ended_at = ${createdAt}
      WHERE session_id = ${sessionId} AND turn_id = ${messageId}`
    if (!quiet) yield* liftChat(sql, sessionEvents, { sessionId, at: createdAt })
    return "replaced" as const
  }

  const session = yield* sql`SELECT 1 FROM sessions
    WHERE session_id = ${sessionId} AND archived_at IS NULL AND session_type IN ('chat', 'channel')`
  if (session.length === 0) throw new Error("Static communication destination is unavailable")
  const [seqRow] = yield* sql<{ readonly sequence: number; readonly turn_index: number }>`
    SELECT COALESCE((SELECT MAX(seq) + 1 FROM session_messages WHERE session_id = ${sessionId}), 0) AS sequence,
      COALESCE((SELECT MAX(turn_index) + 1 FROM session_turns WHERE session_id = ${sessionId}), 0) AS turn_index`
  const sequence = seqRow?.sequence ?? 0
  const turnIndex = seqRow?.turn_index ?? 0
  yield* sql`INSERT INTO session_messages (
      session_id, message_id, seq, role, message_json, client_id, created_at, search_text, author
    ) VALUES (${sessionId}, ${messageId}, ${sequence}, 'interaction', ${messageJson}, NULL,
      ${createdAt}, NULL, ${messageAuthor(message)})`
  yield* hideFromActiveContext(sql, sessionId, sequence)
  yield* sql`INSERT INTO session_turns (
      session_id, turn_id, turn_index, user_message_id, message_start_id, message_end_id,
      message_start_seq, message_end_seq, started_at, ended_at
    ) VALUES (${sessionId}, ${messageId}, ${turnIndex}, ${messageId},
      ${messageId}, ${messageId}, ${sequence}, ${sequence}, ${createdAt}, ${createdAt})`
  if (!quiet) yield* liftChat(sql, sessionEvents, { sessionId, at: createdAt })
  return "inserted" as const
})

interface SeenRow {
  readonly state_version: number
  readonly arrivals_through: number
  readonly question_changes_through: number
  readonly last_acknowledgement_hash: string | null
  readonly acknowledged_at: string | null
}

const decodePayload = (value: string) => {
  const parsed: unknown = parseJsonText(value)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return Effect.fail(
      communicationError("invalid", "Communication delivery payload is not an object")
    )
  return Effect.succeed(parsed as CommunicationDeliveryPayload)
}

const seenState = (row: SeenRow) => ({
  state_version: row.state_version,
  seen_through: {
    arrivals_through: row.arrivals_through,
    question_changes_through: row.question_changes_through
  },
  acknowledgement:
    row.acknowledged_at === null
      ? { kind: SEEN_ACKNOWLEDGEMENT.never }
      : { kind: SEEN_ACKNOWLEDGEMENT.acknowledged, at: row.acknowledged_at }
})

const ensureSeenRow = Effect.fn(function* (sql: SqlClient.SqlClient, spaceId: string) {
  const spaces =
    yield* sql`SELECT 1 FROM spaces WHERE space_id = ${spaceId} AND archived_at IS NULL`
  if (spaces.length === 0) return yield* communicationError("not_found", "Space does not exist")
  yield* sql`INSERT INTO space_continuity_seen(space_id) VALUES(${spaceId}) ON CONFLICT DO NOTHING`
  const [row] =
    yield* sql<SeenRow>`SELECT state_version, arrivals_through, question_changes_through,
      last_acknowledgement_hash, acknowledged_at
    FROM space_continuity_seen WHERE space_id = ${spaceId}`
  if (row === undefined)
    return yield* communicationError("storage", "Space continuity state is unavailable")
  return row
})

const preserveStorage = (cause: unknown) =>
  cause instanceof CommunicationStoreError
    ? cause
    : communicationError("storage", "Communication persistence failed", cause)

export const makeCommunicationStore = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<
  PersistenceDeps,
  "writer" | "chatEvents" | "sessionEvents"
>): CommunicationStore["Service"] => {
  const sql = writer.sql
  const discardDelivery = (
    delivery: { readonly deliveryId: string; readonly attempt: number },
    cause: string
  ) =>
    writer
      .run(
        sql`UPDATE automation_deliveries SET
          status = 'discarded', attempt_count = ${delivery.attempt + 1}, next_attempt_at = NULL,
          last_error = ${cause}
          WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
            AND attempt_count = ${delivery.attempt}`
      )
      .pipe(Effect.mapError(preserveStorage))

  return CommunicationStore.of({
    state: (spaceId) =>
      writer
        .transact(Effect.map(ensureSeenRow(sql, spaceId), (row) => ({ seen: seenState(row) })))
        .pipe(Effect.mapError(preserveStorage)),
    acknowledge: Effect.fn("CommunicationStore.acknowledge")(function* (spaceId, input) {
      return yield* writer.transact(
        Effect.gen(function* () {
          const current = yield* ensureSeenRow(sql, spaceId)
          const acknowledgementHash = sha256Hex(canonicalJson(input))
          if (current.state_version !== input.expected_state_version) {
            if (current.last_acknowledgement_hash === acknowledgementHash) return seenState(current)
            return yield* communicationError("conflict", "Space continuity state changed")
          }
          const arrivals = new Set(
            input.rendered.flatMap((r) =>
              r.kind === RENDERED_CONTINUITY_RECORD.arrival ? [r.arrival_id] : []
            )
          )
          let arrivalTarget = current.arrivals_through
          let questionTarget = current.question_changes_through
          for (const record of input.rendered) {
            if (record.kind === RENDERED_CONTINUITY_RECORD.arrival) {
              const [row] = yield* sql<{ readonly sequence: number }>`
                  SELECT communication_sequence AS sequence FROM automation_deliveries
                  WHERE delivery_id = ${record.arrival_id}
                    AND json_extract(payload, '$.kind') = 'communication'
                    AND json_extract(payload, '$.visible') = 1
                    AND COALESCE(json_extract(payload, '$.shown'), 1) = 1
                    AND json_extract(payload, '$.destinationSpaceId') = ${spaceId}`
              if (row === undefined)
                return yield* communicationError("invalid", "Rendered arrival is not in this Space")
              arrivalTarget = Math.max(arrivalTarget, row.sequence)
            } else {
              const [question] = yield* sql<{ readonly destination_space_id: string | null }>`
                  SELECT destination.space_id AS destination_space_id
                  FROM ${journalRecordsSql(sql)} AS journal
                  JOIN run_questions AS question
                    ON question.question_id = json_extract(journal.data_json, '$.question_id')
                  JOIN sessions AS destination
                    ON destination.session_id = json_extract(journal.data_json, '$.session_id')
                  WHERE journal.stream_id = ${SESSION_LIFECYCLE_STREAM_ID}
                    AND journal.sequence = ${record.revision}
                    AND journal.event_type = 'question_changed'
                    AND question.question_id = ${record.question_id}`
              if (question === undefined)
                return yield* communicationError(
                  "invalid",
                  "Rendered question revision does not exist"
                )
              if (question.destination_space_id !== spaceId)
                return yield* communicationError(
                  "invalid",
                  "Rendered question is not in this Space"
                )
              questionTarget = Math.max(questionTarget, record.revision)
            }
          }
          if (
            arrivalTarget <= current.arrivals_through &&
            questionTarget <= current.question_changes_through
          )
            return seenState(current)
          const missingArrivals = yield* sql<{ readonly delivery_id: string }>`
              SELECT delivery_id FROM automation_deliveries
              JOIN space_conversations AS conversation ON conversation.space_id = ${spaceId}
              WHERE communication_sequence > ${current.arrivals_through}
                AND communication_sequence <= ${arrivalTarget}
                AND json_extract(payload, '$.kind') = 'communication'
                AND json_extract(payload, '$.visible') = 1
                AND COALESCE(json_extract(payload, '$.shown'), 1) = 1
                AND json_extract(payload, '$.destinationSpaceId') = ${spaceId}
                AND json_extract(payload, '$.destinationSessionId') = conversation.session_id`
          if (missingArrivals.some((row) => !arrivals.has(row.delivery_id)))
            return yield* communicationError(
              "conflict",
              "Arrival acknowledgement has a visible gap"
            )
          const now = DateTime.formatIso(yield* DateTime.now)
          const [updated] = yield* sql<SeenRow>`UPDATE space_continuity_seen SET
                state_version = state_version + 1,
                arrivals_through = ${arrivalTarget},
                question_changes_through = ${questionTarget},
                last_acknowledgement_hash = ${acknowledgementHash},
                acknowledged_at = ${now}
              WHERE space_id = ${spaceId} AND state_version = ${input.expected_state_version}
              RETURNING state_version, arrivals_through, question_changes_through, last_acknowledgement_hash, acknowledged_at`
          if (updated === undefined)
            return yield* communicationError("conflict", "Space continuity state changed")
          return seenState(updated)
        })
      )
    }, Effect.mapError(preserveStorage)),
    pendingDeliveries: Effect.fn("CommunicationStore.pendingDeliveries")(function* () {
      const now = iso(yield* Clock.currentTimeMillis)
      const rows = yield* sql<{ readonly delivery_id: string; readonly attempt_count: number }>`
          SELECT delivery_id, attempt_count FROM automation_deliveries
          WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'communication'
            AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
          ORDER BY created_at, delivery_id LIMIT 32`
      return rows.map((row) => ({ deliveryId: row.delivery_id, attempt: row.attempt_count }))
    }, Effect.mapError(preserveStorage)),
    nextDeliveryAttemptAt: (asOf) =>
      nextPendingAttemptAt(sql, sql`json_extract(payload, '$.kind') = 'communication'`, asOf).pipe(
        Effect.mapError(preserveStorage)
      ),
    deliverEnvelope: Effect.fn("CommunicationStore.deliverEnvelope")(function* (delivery) {
      return yield* writer.transact(
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly payload: string }>`
              SELECT payload FROM automation_deliveries
              WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'`
          if (row === undefined) return false
          const payload = yield* decodePayload(row.payload)
          if (!payload.visible || payload.arrival === undefined) {
            const now = iso(yield* Clock.currentTimeMillis)
            yield* sql`UPDATE automation_deliveries SET status = 'delivered',
                delivered_at = COALESCE(delivered_at, ${now})
                WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'`
            return false
          }
          yield* writeCommunicationEnvelopeInTransaction({
            sql,
            sessionEvents,
            sessionId: payload.destinationSessionId,
            messageId: `arrival:${delivery.deliveryId}`,
            envelope: { kind: "arrival", arrival: payload.arrival },
            createdAt: payload.arrival.occurred_at,
            replace: false,
            quiet: payload.shown === false
          })
          const updated = yield* sql`UPDATE automation_deliveries SET status = 'delivered',
                delivered_at = ${payload.arrival.occurred_at},
                destinations = ${canonicalJson([`chat:${payload.destinationSessionId}`])},
                next_attempt_at = NULL, last_error = NULL
              WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
              RETURNING delivery_id`
          if (updated.length === 0) return false
          yield* chatEvents.appendInTransaction({
            sessionId: payload.destinationSessionId,
            events: [{ event: { type: "transcript_changed" } satisfies ChatProjectionEvent }]
          })
          return true
        })
      )
    }, Effect.mapError(preserveStorage)),
    deferDelivery: Effect.fn("CommunicationStore.deferDelivery")(function* (delivery, cause) {
      const decision = nextOutboxRetry(yield* Clock.currentTimeMillis, delivery.attempt + 1)
      if (decision.kind === OUTBOX_RETRY_DECISION.deadLetter) {
        yield* discardDelivery(delivery, cause)
        yield* Effect.logError("Communication delivery dead-lettered after retry cap", {
          deliveryId: delivery.deliveryId,
          attempt: decision.attempt,
          error: cause
        })
        return
      }
      yield* writer
        .run(
          sql`UPDATE automation_deliveries SET
            attempt_count = ${decision.attempt}, next_attempt_at = ${decision.nextAttemptAt},
            last_error = ${cause}
            WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
              AND attempt_count = ${delivery.attempt}`
        )
        .pipe(Effect.mapError(preserveStorage))
    }),
    deadLetterDelivery: Effect.fn("CommunicationStore.deadLetterDelivery")(
      function* (delivery, cause) {
        yield* discardDelivery(delivery, cause)
        yield* Effect.logError("Communication delivery dead-lettered on permanent failure", {
          deliveryId: delivery.deliveryId,
          attempt: delivery.attempt + 1,
          error: cause
        })
      }
    )
  })
}
