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
  new CommunicationStoreError({
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export const runDoor = Effect.fn(function* (
  sql: SqlClient.SqlClient,
  label: string,
  source: SourceRunRow,
  context: RunContext
) {
  const href = chatHref({ publicRef: source.source_ref })
  const owner = context.belongs_to ?? context.origin
  const automationId = owner.kind === RUN_ORIGIN.automation ? owner.automation_id : undefined
  const automation =
    automationId === undefined
      ? undefined
      : (yield* sql<{ readonly name: string; readonly automation_ref: string }>`
          SELECT name, automation_ref FROM scheduled_tasks
          WHERE task_id = ${automationId}`)[0]
  if (automation === undefined)
    return {
      kind: "run",
      label,
      run_id: source.run_id,
      session_ref: source.source_ref,
      href
    } satisfies CommunicationDoor
  return {
    kind: "automation_run",
    label: automation.name.trim().slice(0, 160),
    automation_ref: automation.automation_ref,
    run_id: source.run_id,
    session_ref: source.source_ref,
    href
  } satisfies CommunicationDoor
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
  const rows = yield* sql<{ readonly sequence: number }>`
    UPDATE communication_sequence_clock
    SET current_sequence = current_sequence + 1
    WHERE singleton_id = 1
    RETURNING current_sequence AS sequence`
  const sequence = rows[0]?.sequence
  if (sequence === undefined)
    return yield* communicationError("storage", "Communication clock is unavailable")
  return sequence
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
  const communication = yield* Schema.decodeUnknownEffect(CommunicationEnvelopeSchema)(
    options.envelope
  )
  const message = yield* Schema.decodeUnknownEffect(StoredMessageEnvelopeSchema)({
    message_id: options.messageId,
    turn_id: options.messageId,
    role: ROLE.interaction,
    from: { source: INTERACTION_SOURCE.harness, id: "communication" },
    kind: INTERACTION_KIND.event,
    content: "",
    communication,
    created_at: options.createdAt
  })
  const messageJson = JSON.stringify(message)
  const existing = yield* options.sql<{ readonly message_json: string; readonly seq: number }>`
    SELECT message_json, seq FROM session_messages
    WHERE session_id = ${options.sessionId} AND message_id = ${options.messageId}
  `
  const stored = existing[0]
  if (stored !== undefined) {
    if (stored.message_json === messageJson) return "unchanged" as const
    if (!options.replace) throw new Error("Static communication message identity changed")
    yield* options.sql`UPDATE session_messages
      SET message_json = ${messageJson}, created_at = ${options.createdAt}, search_text = NULL
      WHERE session_id = ${options.sessionId} AND message_id = ${options.messageId}`
    yield* options.sql`UPDATE session_turns
      SET started_at = ${options.createdAt}, ended_at = ${options.createdAt}
      WHERE session_id = ${options.sessionId} AND turn_id = ${options.messageId}`
    if (!options.quiet)
      yield* liftChat(options.sql, options.sessionEvents, {
        sessionId: options.sessionId,
        at: options.createdAt
      })
    return "replaced" as const
  }

  const session = yield* options.sql`SELECT 1 FROM sessions
    WHERE session_id = ${options.sessionId} AND archived_at IS NULL
      AND session_type IN ('chat', 'channel')`
  if (session.length === 0) throw new Error("Static communication destination is unavailable")
  const sequences = yield* options.sql<{ readonly sequence: number; readonly turn_index: number }>`
    SELECT
      COALESCE((SELECT MAX(seq) + 1 FROM session_messages
        WHERE session_id = ${options.sessionId}), 0) AS sequence,
      COALESCE((SELECT MAX(turn_index) + 1 FROM session_turns
        WHERE session_id = ${options.sessionId}), 0) AS turn_index
  `
  const sequence = sequences[0]?.sequence ?? 0
  const turnIndex = sequences[0]?.turn_index ?? 0
  yield* options.sql`INSERT INTO session_messages (
      session_id, message_id, seq, role, message_json, client_id, created_at, search_text, author
    ) VALUES (
      ${options.sessionId}, ${options.messageId}, ${sequence}, 'interaction', ${messageJson}, NULL,
      ${options.createdAt}, NULL, ${messageAuthor(message)}
    )`
  yield* hideFromActiveContext(options.sql, options.sessionId, sequence)
  yield* options.sql`INSERT INTO session_turns (
      session_id, turn_id, turn_index, user_message_id, message_start_id, message_end_id,
      message_start_seq, message_end_seq, started_at, ended_at
    ) VALUES (
      ${options.sessionId}, ${options.messageId}, ${turnIndex}, ${options.messageId},
      ${options.messageId}, ${options.messageId}, ${sequence}, ${sequence},
      ${options.createdAt}, ${options.createdAt}
    )`
  if (!options.quiet)
    yield* liftChat(options.sql, options.sessionEvents, {
      sessionId: options.sessionId,
      at: options.createdAt
    })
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
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Effect.fail(
      communicationError("invalid", "Communication delivery payload is not an object")
    )
  }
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
  const rows = yield* sql<SeenRow>`SELECT state_version, arrivals_through, question_changes_through,
      last_acknowledgement_hash, acknowledged_at
    FROM space_continuity_seen WHERE space_id = ${spaceId}`
  const row = rows[0]
  if (row === undefined)
    return yield* communicationError("storage", "Space continuity state is unavailable")
  return row
})

const mapStorage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof CommunicationStoreError
        ? cause
        : communicationError("storage", "Communication persistence failed", cause)
    )
  )

export const makeCommunicationStore = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<
  PersistenceDeps,
  "writer" | "chatEvents" | "sessionEvents"
>): CommunicationStore["Service"] => {
  const sql = writer.sql
  const state: CommunicationStore["Service"]["state"] = Effect.fn(function* (spaceId) {
    return yield* mapStorage(
      writer.transact(
        Effect.gen(function* () {
          return { seen: seenState(yield* ensureSeenRow(sql, spaceId)) }
        })
      )
    )
  })

  const acknowledge: CommunicationStore["Service"]["acknowledge"] = Effect.fn(
    function* (spaceId, input) {
      return yield* mapStorage(
        writer.transact(
          Effect.gen(function* () {
            const current = yield* ensureSeenRow(sql, spaceId)
            const acknowledgementHash = sha256Hex(canonicalJson(input))
            if (current.state_version !== input.expected_state_version) {
              if (current.last_acknowledgement_hash === acknowledgementHash)
                return seenState(current)
              return yield* communicationError("conflict", "Space continuity state changed")
            }
            const arrivals = new Set(
              input.rendered.flatMap((record) =>
                record.kind === RENDERED_CONTINUITY_RECORD.arrival ? [record.arrival_id] : []
              )
            )
            let arrivalTarget = current.arrivals_through
            let questionTarget = current.question_changes_through
            for (const record of input.rendered) {
              if (record.kind === RENDERED_CONTINUITY_RECORD.arrival) {
                const rows = yield* sql<{
                  readonly sequence: number
                }>`SELECT communication_sequence AS sequence
            FROM automation_deliveries
            WHERE delivery_id = ${record.arrival_id}
              AND json_extract(payload, '$.kind') = 'communication'
              AND json_extract(payload, '$.visible') = 1
              AND COALESCE(json_extract(payload, '$.shown'), 1) = 1
              AND json_extract(payload, '$.destinationSpaceId') = ${spaceId}`
                if (rows[0] === undefined)
                  return yield* communicationError(
                    "invalid",
                    "Rendered arrival is not in this Space"
                  )
                arrivalTarget = Math.max(arrivalTarget, rows[0].sequence)
              } else {
                const rows = yield* sql<{ readonly destination_space_id: string | null }>`SELECT
              destination.space_id AS destination_space_id
            FROM ${journalRecordsSql(sql)} AS journal
            JOIN run_questions AS question
              ON question.question_id = json_extract(journal.data_json, '$.question_id')
            JOIN sessions AS destination
              ON destination.session_id = json_extract(journal.data_json, '$.session_id')
            WHERE journal.stream_id = ${SESSION_LIFECYCLE_STREAM_ID}
              AND journal.sequence = ${record.revision}
              AND journal.event_type = 'question_changed'
              AND question.question_id = ${record.question_id}`
                const question = rows[0]
                if (question === undefined) {
                  return yield* communicationError(
                    "invalid",
                    "Rendered question revision does not exist"
                  )
                }
                if (question.destination_space_id !== spaceId) {
                  return yield* communicationError(
                    "invalid",
                    "Rendered question is not in this Space"
                  )
                }
                questionTarget = Math.max(questionTarget, record.revision)
              }
            }
            if (
              arrivalTarget <= current.arrivals_through &&
              questionTarget <= current.question_changes_through
            )
              return seenState(current)
            const missingArrivals = yield* sql<{ readonly delivery_id: string }>`SELECT delivery_id
        FROM automation_deliveries
        JOIN space_conversations AS conversation ON conversation.space_id = ${spaceId}
        WHERE communication_sequence > ${current.arrivals_through}
          AND communication_sequence <= ${arrivalTarget}
          AND json_extract(payload, '$.kind') = 'communication'
          AND json_extract(payload, '$.visible') = 1
          AND COALESCE(json_extract(payload, '$.shown'), 1) = 1
          AND json_extract(payload, '$.destinationSpaceId') = ${spaceId}
          AND json_extract(payload, '$.destinationSessionId') = conversation.session_id`
            if (missingArrivals.some((row) => !arrivals.has(row.delivery_id))) {
              return yield* communicationError(
                "conflict",
                "Arrival acknowledgement has a visible gap"
              )
            }
            const now = DateTime.formatIso(yield* DateTime.now)
            const rows = yield* sql<SeenRow>`UPDATE space_continuity_seen SET
          state_version = state_version + 1,
          arrivals_through = ${arrivalTarget},
          question_changes_through = ${questionTarget},
          last_acknowledgement_hash = ${acknowledgementHash},
          acknowledged_at = ${now}
        WHERE space_id = ${spaceId} AND state_version = ${input.expected_state_version}
        RETURNING state_version, arrivals_through, question_changes_through, last_acknowledgement_hash, acknowledged_at`
            if (rows[0] === undefined)
              return yield* communicationError("conflict", "Space continuity state changed")
            return seenState(rows[0])
          })
        )
      )
    }
  )

  const pendingDeliveries: CommunicationStore["Service"]["pendingDeliveries"] = Effect.fn(
    function* () {
      const now = iso(yield* Clock.currentTimeMillis)
      const rows = yield* mapStorage(sql<{
        readonly delivery_id: string
        readonly attempt_count: number
      }>`
      SELECT delivery_id, attempt_count
      FROM automation_deliveries
      WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'communication'
        AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
      ORDER BY created_at, delivery_id LIMIT 32`)
      return rows.map((row) => ({ deliveryId: row.delivery_id, attempt: row.attempt_count }))
    }
  )

  const deliverEnvelope: CommunicationStore["Service"]["deliverEnvelope"] = Effect.fn(
    function* (delivery) {
      return yield* mapStorage(
        writer.transact(
          Effect.gen(function* () {
            const row = (yield* sql<{
              readonly payload: string
            }>`SELECT payload FROM automation_deliveries
        WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'`)[0]
            if (row === undefined) return false
            const payload = yield* decodePayload(row.payload)
            if (!payload.visible || payload.arrival === undefined) {
              const now = iso(yield* Clock.currentTimeMillis)
              yield* sql`UPDATE automation_deliveries SET status = 'delivered',
          delivered_at = COALESCE(delivered_at, ${now})
          WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'`
              return false
            }
            const envelope: CommunicationEnvelope = {
              kind: "arrival",
              arrival: payload.arrival
            }
            yield* writeCommunicationEnvelopeInTransaction({
              sql,
              sessionEvents,
              sessionId: payload.destinationSessionId,
              messageId: `arrival:${delivery.deliveryId}`,
              envelope,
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
      )
    }
  )

  const discardDelivery = (
    delivery: { readonly deliveryId: string; readonly attempt: number },
    cause: string
  ) => {
    const attempt = delivery.attempt + 1
    return mapStorage(
      writer.run(sql`UPDATE automation_deliveries SET
      status = 'discarded', attempt_count = ${attempt}, next_attempt_at = NULL,
      last_error = ${cause}
      WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
        AND attempt_count = ${delivery.attempt}`)
    )
  }

  const deferDelivery: CommunicationStore["Service"]["deferDelivery"] = Effect.fn(
    function* (delivery, cause) {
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
      yield* mapStorage(
        writer.run(sql`UPDATE automation_deliveries SET
      attempt_count = ${decision.attempt}, next_attempt_at = ${decision.nextAttemptAt},
      last_error = ${cause}
      WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
        AND attempt_count = ${delivery.attempt}`)
      )
    }
  )

  const deadLetterDelivery: CommunicationStore["Service"]["deadLetterDelivery"] = Effect.fn(
    function* (delivery, cause) {
      yield* discardDelivery(delivery, cause)
      yield* Effect.logError("Communication delivery dead-lettered on permanent failure", {
        deliveryId: delivery.deliveryId,
        attempt: delivery.attempt + 1,
        error: cause
      })
    }
  )

  return CommunicationStore.of({
    state,
    acknowledge,
    pendingDeliveries,
    deliverEnvelope,
    deferDelivery,
    deadLetterDelivery
  })
}
