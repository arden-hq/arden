import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import type { Statement as PendingArchiveStatement } from "effect/unstable/sql/Statement"
import { AutomationContextModeSchema } from "@arden-hq/protocol/effect/automations"
import { CHAT_QUEUE_LIMIT } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Option, Schema } from "effect"
import { QuestionAnswerSchema } from "@arden-hq/protocol/effect/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"

import type { ChatEventStore } from "../events/store.js"
import type { PersistenceDeps } from "./deps.js"
import type { RunCancelTarget } from "../chat/send-contracts.js"
import type { SessionLifecycleEventError, SessionLifecycleEvents } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { AutomationId } from "../automations/model.js"
import { activeRunStatusList, foregroundRunStatusList } from "./status-sets.js"
import { appendQuestionChanges } from "./run-question-read.js"
import { decodeJson, encodeJson } from "./json.js"
import { keyMessageJson, loadSession } from "./chat-transcript.js"
import {
  type ChatQueuedMessage,
  type ChatQueueEnqueueInput,
  ChatWriteConflictError,
  type ChatWriteError,
  type ChatWriteStore
} from "../chat/store.js"
import { type ChatWriteOperation, mapFailure, validateInput, writeError } from "./session-rows.js"
import { JsonObjectSchema } from "../json.js"
import { type StoredMessageEnvelope, StoredMessageEnvelopeSchema } from "../transcript/model.js"

export interface RunRow {
  readonly run_id: string
  readonly session_id: string
  readonly turn_id: string
  readonly status: string
  readonly client_id: string | null
  readonly assistant_message_id: string
  readonly model_id: string | null
  readonly reasoning_effort: string | null
  readonly approval_mode: "read_only" | "ask" | "safe" | "allow"
  readonly output_schema: string | null
  readonly last_seq: number | null
  readonly automation_task_id: string | null
  readonly automation_name: string | null
  readonly automation_context_mode: string | null
}

export const runAutomationOrigin = Effect.fn("SqliteChatWriteStore.runAutomationOrigin")(function* (
  row: Pick<RunRow, "run_id" | "session_id" | "automation_task_id" | "automation_name">,
  operation: ChatWriteOperation
) {
  if (row.automation_task_id === null && row.automation_name === null) return null
  if (row.automation_task_id !== null && row.automation_name !== null) {
    return { automationId: AutomationId.make(row.automation_task_id), name: row.automation_name }
  }
  return yield* writeError(operation, "corrupt", "Chat run has incomplete Automation identity", {
    runId: row.run_id,
    sessionId: row.session_id
  })
})

const decodeOutputSchema = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObjectSchema))

export const runOutputSchema = Effect.fn("SqliteChatWriteStore.runOutputSchema")(function* (
  row: Pick<RunRow, "run_id" | "session_id" | "output_schema">,
  operation: ChatWriteOperation
) {
  if (row.output_schema === null) return null
  return yield* decodeOutputSchema(row.output_schema).pipe(
    Effect.mapError((cause) =>
      writeError(operation, "corrupt", "Chat run has an invalid output schema", {
        runId: row.run_id,
        sessionId: row.session_id,
        cause
      })
    )
  )
})

const isAutomationContextMode = Schema.is(AutomationContextModeSchema)

export const runAutomationContextMode = Effect.fn("SqliteChatWriteStore.runAutomationContextMode")(
  function* (
    row: Pick<RunRow, "run_id" | "session_id" | "automation_task_id" | "automation_context_mode">,
    operation: ChatWriteOperation
  ) {
    if (row.automation_task_id === null && row.automation_context_mode === null) return null
    if (row.automation_task_id !== null && isAutomationContextMode(row.automation_context_mode)) {
      return row.automation_context_mode
    }
    return yield* writeError(operation, "corrupt", "Chat run has invalid Automation context mode", {
      runId: row.run_id,
      sessionId: row.session_id
    })
  }
)

export const loadRun = Effect.fn("SqliteChatWriteStore.loadRun")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  operation: ChatWriteOperation
) {
  const rows = yield* sql<RunRow>`
    SELECT run_id, session_id,
           json_extract(metadata_json, '$.turn_id') AS turn_id,
           status, client_id, assistant_message_id,
           model_id, reasoning_effort, last_seq,
           COALESCE(json_extract(metadata_json, '$.approval_mode'), 'ask') AS approval_mode,
           json_extract(metadata_json, '$.output_schema') AS output_schema,
           json_extract(metadata_json, '$.automation.task_id') AS automation_task_id,
           json_extract(metadata_json, '$.automation.name') AS automation_name,
           json_extract(metadata_json, '$.automation.context_mode') AS automation_context_mode
    FROM chat_runs
    WHERE run_id = ${runId}
    LIMIT 1
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not load chat run", {
        runId,
        cause
      })
    )
  )
  const row = rows[0]
  if (row === undefined) {
    return yield* writeError(operation, "not_found", "Chat run was not found", { runId })
  }
  if (typeof row.turn_id !== "string" || row.turn_id.length === 0) {
    return yield* writeError(operation, "corrupt", "Chat run has no durable turn id", {
      runId,
      sessionId: row.session_id
    })
  }
  return row
})

export const loadActiveRun = Effect.fn("SqliteChatWriteStore.loadActiveRun")(function* (
  sql: SqlClient.SqlClient,
  input: RunCancelTarget
) {
  const rows =
    input.runId !== undefined
      ? yield* sql<RunRow>`
      SELECT run_id, session_id,
             json_extract(metadata_json, '$.turn_id') AS turn_id,
             status, client_id, assistant_message_id,
             model_id, reasoning_effort, last_seq,
             COALESCE(json_extract(metadata_json, '$.approval_mode'), 'ask') AS approval_mode,
             json_extract(metadata_json, '$.output_schema') AS output_schema,
             json_extract(metadata_json, '$.automation.task_id') AS automation_task_id,
             json_extract(metadata_json, '$.automation.name') AS automation_name,
             json_extract(metadata_json, '$.automation.context_mode') AS automation_context_mode
      FROM chat_runs
      WHERE run_id = ${input.runId}
        AND status IN ${activeRunStatusList}
      LIMIT 1
    `.pipe(
          Effect.mapError((cause) =>
            writeError("cancel", "storage", "Could not load active chat run", {
              runId: input.runId,
              cause
            })
          )
        )
      : yield* sql<RunRow>`
      SELECT run_id, session_id,
             json_extract(metadata_json, '$.turn_id') AS turn_id,
             status, client_id, assistant_message_id,
             model_id, reasoning_effort, last_seq,
             COALESCE(json_extract(metadata_json, '$.approval_mode'), 'ask') AS approval_mode,
             json_extract(metadata_json, '$.output_schema') AS output_schema,
             json_extract(metadata_json, '$.automation.task_id') AS automation_task_id,
             json_extract(metadata_json, '$.automation.name') AS automation_name,
             json_extract(metadata_json, '$.automation.context_mode') AS automation_context_mode
      FROM chat_runs
      WHERE session_id = ${input.sessionId}
        AND status IN ${activeRunStatusList}
      ORDER BY updated_at DESC, started_at DESC, run_id DESC
      LIMIT 1
    `.pipe(
          Effect.mapError((cause) =>
            writeError("cancel", "storage", "Could not load active chat run", {
              sessionId: input.sessionId,
              cause
            })
          )
        )
  const row = rows[0]
  if (row === undefined) {
    return yield* writeError("cancel", "not_found", "Active chat run was not found", {
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId })
    })
  }
  if (typeof row.turn_id !== "string" || row.turn_id.length === 0) {
    return yield* writeError("cancel", "corrupt", "Chat run has no durable turn id", {
      runId: row.run_id,
      sessionId: row.session_id
    })
  }
  return row
})

export const requireReceiptForRun = Effect.fn("SqliteChatWriteStore.requireReceiptForRun")(
  function* (sql: SqlClient.SqlClient, run: RunRow, operation: ChatWriteOperation) {
    if (run.client_id === null) {
      return yield* writeError(operation, "corrupt", "Chat run has no client id", {
        sessionId: run.session_id,
        runId: run.run_id
      })
    }
    const rows = yield* sql<{ readonly run_id: string | null }>`
    SELECT run_id
    FROM chat_idempotency_keys
    WHERE session_id = ${run.session_id} AND client_id = ${run.client_id}
    LIMIT 1
  `.pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not inspect run receipt", {
          sessionId: run.session_id,
          runId: run.run_id,
          cause
        })
      )
    )
    const receipt = rows[0]
    if (receipt?.run_id !== run.run_id) {
      return yield* writeError(
        operation,
        "corrupt",
        "Chat run idempotency receipt is missing or drifted",
        {
          sessionId: run.session_id,
          runId: run.run_id
        }
      )
    }
  }
)

export const setCheckpoint = Effect.fn("SqliteChatWriteStore.setCheckpoint")(function* (
  sql: SqlClient.SqlClient,
  chatEvents: ChatEventStore["Service"],
  sessionId: string,
  runId: string,
  sequence: number,
  operation: ChatWriteOperation
) {
  yield* sql`
    UPDATE chat_runs
    SET last_seq = CASE
      WHEN last_seq IS NULL OR last_seq < ${sequence} THEN ${sequence}
      ELSE last_seq
    END
    WHERE run_id = ${runId}
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not update run checkpoint", {
        sessionId,
        runId,
        cause
      })
    )
  )
  yield* chatEvents.setCheckpointInTransaction(sessionId, sequence).pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not update session checkpoint", {
        sessionId,
        runId,
        cause
      })
    )
  )
})

interface PendingMessageRow {
  readonly client_id: string
  readonly message_id: string | null
  readonly message_json: string | null
  readonly created_at: string
}

export const loadPendingInTransaction = Effect.fn("SqliteChatWriteStore.loadPending")(function* (
  sql: SqlClient.SqlClient,
  run: RunRow,
  operation: ChatWriteOperation
) {
  const rows = yield* sql<PendingMessageRow>`
    SELECT receipts.client_id, receipts.message_id,
           ${keyMessageJson(sql, "receipts")} AS message_json, receipts.created_at
    FROM chat_idempotency_keys AS receipts
    WHERE receipts.session_id = ${run.session_id}
      AND receipts.run_id = ${run.run_id}
      AND receipts.status = 'queued'
    ORDER BY receipts.created_at, receipts.client_id
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not load pending chat messages", {
        sessionId: run.session_id,
        runId: run.run_id,
        cause
      })
    )
  )

  const messages = yield* Effect.forEach(
    rows,
    Effect.fn("SqliteChatWriteStore.messages.row")(function* (row) {
      if (row.message_id === null || row.message_json === null) {
        return yield* writeError(operation, "corrupt", "Pending chat message is missing", {
          sessionId: run.session_id,
          runId: run.run_id
        })
      }
      const message = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
        Effect.mapError((cause) =>
          writeError(operation, "corrupt", "Pending chat message is corrupt", {
            sessionId: run.session_id,
            runId: run.run_id,
            cause
          })
        )
      )
      if (
        (message.role !== ROLE.user && message.role !== ROLE.interaction) ||
        message.message_id !== row.message_id ||
        message.client_id !== row.client_id
      ) {
        return yield* writeError(operation, "corrupt", "Pending chat message identity is invalid", {
          sessionId: run.session_id,
          runId: run.run_id
        })
      }
      return message
    })
  )

  return {
    messages,
    events: rows.map((row) => ({
      event: {
        type: "message_ingested",
        client_id: row.client_id,
        run_id: run.run_id
      } satisfies ChatProjectionEvent,
      runId: run.run_id
    }))
  }
})

export const markPendingIngested = Effect.fn("SqliteChatWriteStore.markPendingIngested")(function* (
  sql: SqlClient.SqlClient,
  run: RunRow,
  timestamp: string,
  operation: ChatWriteOperation
) {
  yield* sql`
    UPDATE chat_idempotency_keys
    SET status = 'ingested', updated_at = ${timestamp}
    WHERE session_id = ${run.session_id}
      AND run_id = ${run.run_id}
      AND status = 'queued'
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not settle pending chat messages", {
        sessionId: run.session_id,
        runId: run.run_id,
        cause
      })
    )
  )
})

const answeredQuestionIds = (messages: ReadonlyArray<StoredMessageEnvelope>): Array<string> =>
  messages.flatMap((message) => {
    const marker = Schema.decodeUnknownOption(QuestionAnswerSchema)(message.question_answer)
    return Option.isSome(marker) ? [marker.value.question_id] : []
  })

export const announceAnswers = (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly messages: ReadonlyArray<StoredMessageEnvelope>
}): Effect.Effect<void, SessionLifecycleEventError | SqlError, UnitOfWork> =>
  appendQuestionChanges({
    sql: options.sql,
    sessionEvents: options.sessionEvents,
    questionIds: answeredQuestionIds(options.messages)
  })

export const dropPendingArchive = (
  sql: SqlClient.SqlClient,
  sessionId: string
): PendingArchiveStatement<Row> =>
  sql`DELETE FROM session_pending_archives WHERE session_id = ${sessionId}`

export const chatArrivalWaitingSql = (
  sql: SqlClient.SqlClient,
  session: Statement.Fragment
): Statement.Statement<Row> =>
  sql`EXISTS (SELECT 1 FROM automation_deliveries AS arrival WHERE arrival.status = 'pending'
    AND (json_extract(arrival.payload, '$.sessionId') = ${session}
      OR json_extract(arrival.payload, '$.destinationSessionId') = ${session}))`

const QueuedImagesSchema = Schema.Array(
  Schema.Struct({
    mediaType: Schema.Literals(["image/png", "image/jpeg"] as const),
    data: Schema.NonEmptyString
  })
)

const queuedMessageAddressSchema = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  clientId: Schema.NonEmptyString
})

const enqueueInputSchema = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  clientId: Schema.NonEmptyString,
  message: Schema.String,
  images: QueuedImagesSchema,
  sentFrom: Schema.optionalKey(Schema.Literals(["answer", "visualization"] as const))
}).check(
  Schema.makeFilter((input) =>
    input.message.trim().length > 0 || input.images.length > 0
      ? undefined
      : { path: ["message"], issue: "message or images must contain content" }
  )
)

interface QueuedMessageRow {
  readonly client_id: string
  readonly message: string
  readonly images_json: string
  readonly enqueued_at: string
  readonly sent_from: "answer" | "visualization" | null
  readonly failed_reason: string | null
}

const decodeQueuedMessage = Effect.fn("SqliteChatWriteStore.decodeQueuedMessage")(function* (
  row: QueuedMessageRow,
  sessionId: string
) {
  const images = yield* decodeJson(QueuedImagesSchema, row.images_json).pipe(
    Effect.mapError((cause) =>
      writeError("list_queued", "corrupt", "Queued images are corrupt", {
        sessionId,
        cause
      })
    )
  )
  return {
    clientId: row.client_id,
    message: row.message,
    images,
    enqueuedAt: row.enqueued_at,
    ...(row.sent_from === null ? {} : { sentFrom: row.sent_from }),
    ...(row.failed_reason === null ? {} : { failedReason: row.failed_reason })
  }
})

const loadQueuedMessage = Effect.fn("SqliteChatWriteStore.loadQueuedMessage")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  clientId: string
) {
  const rows = yield* sql<QueuedMessageRow>`
    SELECT client_id, message, images_json, enqueued_at, sent_from, failed_reason
    FROM session_queued_messages
    WHERE session_id = ${sessionId} AND client_id = ${clientId}
    LIMIT 1
  `.pipe(
    Effect.mapError((cause) =>
      writeError("list_queued", "storage", "Could not read the queued message", {
        sessionId,
        cause
      })
    )
  )
  return rows[0] ?? null
})

export const claimQueued = (
  sql: SqlClient.SqlClient,
  input: { readonly sessionId: string; readonly clientId: string; readonly headOnly: boolean }
): Effect.Effect<boolean, ChatWriteError> =>
  (input.headOnly
    ? sql<{ readonly client_id: string }>`
        DELETE FROM session_queued_messages
        WHERE session_id = ${input.sessionId} AND client_id = ${input.clientId}
          AND client_id = (
            SELECT client_id FROM session_queued_messages
            WHERE session_id = ${input.sessionId}
            ORDER BY position, enqueued_at, client_id LIMIT 1)
        RETURNING client_id`
    : sql<{ readonly client_id: string }>`
        DELETE FROM session_queued_messages
        WHERE session_id = ${input.sessionId} AND client_id = ${input.clientId}
        RETURNING client_id`
  ).pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.mapError((cause) =>
      writeError("start", "storage", "Could not claim the queued message", {
        sessionId: input.sessionId,
        cause
      })
    )
  )

export const makeChatQueue = ({
  writer
}: Pick<PersistenceDeps, "writer">): Pick<
  ChatWriteStore["Service"],
  | "enqueue"
  | "listQueued"
  | "cancelQueued"
  | "reorderQueued"
  | "dueQueueHeads"
  | "failQueued"
  | "onEnqueue"
> => {
  const sql = writer.sql
  const enqueueListeners = new Set<() => void>()
  const onEnqueue = (wake: () => void) =>
    Effect.acquireRelease(
      Effect.sync(() => enqueueListeners.add(wake)),
      () => Effect.sync(() => enqueueListeners.delete(wake))
    ).pipe(Effect.asVoid)
  const enqueue = Effect.fn("SqliteChatWriteStore.enqueue")(function* (
    input: ChatQueueEnqueueInput
  ) {
    const valid = yield* validateInput(enqueueInputSchema, input, "enqueue")
    const imagesJson = yield* encodeJson(QueuedImagesSchema, valid.images).pipe(
      Effect.mapError((cause) =>
        writeError("enqueue", "invalid", "Queued images cannot be encoded", {
          sessionId: valid.sessionId,
          cause
        })
      )
    )
    const enqueuedAt = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          yield* loadSession(sql, valid.sessionId, "enqueue")
          const existing = yield* loadQueuedMessage(sql, valid.sessionId, valid.clientId)
          if (existing !== null) return yield* decodeQueuedMessage(existing, valid.sessionId)
          const counts = yield* sql<{ readonly queued: number }>`
          SELECT count(*) AS queued FROM session_queued_messages
          WHERE session_id = ${valid.sessionId}
        `
          if ((counts[0]?.queued ?? 0) >= CHAT_QUEUE_LIMIT) {
            return yield* new ChatWriteConflictError({
              sessionId: valid.sessionId,
              clientId: valid.clientId,
              message: `A chat can hold ${CHAT_QUEUE_LIMIT} queued messages`
            })
          }
          yield* dropPendingArchive(sql, valid.sessionId)
          yield* sql`
          INSERT INTO session_queued_messages (
            session_id, client_id, message, images_json, enqueued_at, sent_from, position
          ) SELECT ${valid.sessionId}, ${valid.clientId}, ${valid.message}, ${imagesJson}, ${enqueuedAt},
              ${valid.sentFrom ?? null},
              COALESCE(MAX(position), -1) + 1
            FROM session_queued_messages WHERE session_id = ${valid.sessionId}
        `
          return {
            clientId: valid.clientId,
            message: valid.message,
            images: valid.images,
            enqueuedAt,
            ...(valid.sentFrom === undefined ? {} : { sentFrom: valid.sentFrom })
          } satisfies ChatQueuedMessage
        })
      )
      .pipe(
        Effect.mapError(mapFailure("enqueue", { sessionId: valid.sessionId })),
        Effect.tap(() => Effect.sync(() => enqueueListeners.forEach((wake) => wake())))
      )
  })

  const listQueued = Effect.fn("SqliteChatWriteStore.listQueued")(function* (sessionId: string) {
    const valid = yield* validateInput(
      Schema.Struct({ sessionId: Schema.NonEmptyString }),
      { sessionId },
      "list_queued"
    )
    const rows = yield* sql<QueuedMessageRow>`
      SELECT client_id, message, images_json, enqueued_at, sent_from, failed_reason
      FROM session_queued_messages
      WHERE session_id = ${valid.sessionId}
      ORDER BY position, enqueued_at, client_id
    `.pipe(Effect.mapError(mapFailure("list_queued", { sessionId: valid.sessionId })))
    return yield* Effect.forEach(rows, (row) => decodeQueuedMessage(row, valid.sessionId))
  })

  const reorderQueued: ChatWriteStore["Service"]["reorderQueued"] = Effect.fn(function* (input) {
    const valid = yield* validateInput(
      Schema.Struct({
        sessionId: Schema.NonEmptyString,
        clientIds: Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(CHAT_QUEUE_LIMIT))
      }),
      input,
      "reorder_queued"
    )
    if (new Set(valid.clientIds).size !== valid.clientIds.length) {
      return yield* writeError(
        "reorder_queued",
        "invalid",
        "Queued message identities must be unique"
      )
    }
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          yield* loadSession(sql, valid.sessionId, "reorder_queued")
          const current = yield* listQueued(valid.sessionId)
          const ids = new Set(current.map((message) => message.clientId))
          if (ids.size !== valid.clientIds.length || valid.clientIds.some((id) => !ids.has(id))) {
            return yield* writeError(
              "reorder_queued",
              "invalid",
              "The queue changed; reload it before reordering"
            )
          }
          for (const [position, clientId] of valid.clientIds.entries()) {
            yield* sql`UPDATE session_queued_messages SET position = ${position}
          WHERE session_id = ${valid.sessionId} AND client_id = ${clientId}`
          }
          return yield* listQueued(valid.sessionId)
        })
      )
      .pipe(Effect.mapError(mapFailure("reorder_queued", { sessionId: valid.sessionId })))
  })

  const cancelQueued = Effect.fn("SqliteChatWriteStore.cancelQueued")(function* (input: {
    readonly sessionId: string
    readonly clientId: string
  }) {
    const valid = yield* validateInput(queuedMessageAddressSchema, input, "cancel_queued")
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const existing = yield* loadQueuedMessage(sql, valid.sessionId, valid.clientId)
          if (existing === null) return false
          yield* sql`
          DELETE FROM session_queued_messages
          WHERE session_id = ${valid.sessionId} AND client_id = ${valid.clientId}
        `
          return true
        })
      )
      .pipe(Effect.mapError(mapFailure("cancel_queued", { sessionId: valid.sessionId })))
  })

  const dueQueueHeads = Effect.fn("SqliteChatWriteStore.dueQueueHeads")(function* () {
    const retryBefore = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { minutes: 1 }))
    const rows = yield* sql<QueuedMessageRow & { readonly session_id: string }>`
      SELECT head.session_id, head.client_id, head.message, head.images_json, head.enqueued_at,
        head.sent_from, head.failed_reason
      FROM session_queued_messages AS head
      JOIN sessions AS session ON session.session_id = head.session_id
      WHERE session.archived_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM session_queued_messages AS earlier
          WHERE earlier.session_id = head.session_id
            AND (earlier.position, earlier.enqueued_at, earlier.client_id)
              < (head.position, head.enqueued_at, head.client_id))
        AND NOT EXISTS (
          SELECT 1 FROM chat_runs AS run
          WHERE run.session_id = head.session_id AND run.status IN ${foregroundRunStatusList})
        AND (head.failed_at IS NULL
          OR head.failed_at < ${retryBefore}
          OR EXISTS (
          SELECT 1 FROM chat_runs AS run
          WHERE run.session_id = head.session_id AND run.updated_at > head.failed_at))
      ORDER BY head.enqueued_at, head.client_id
    `.pipe(Effect.mapError(mapFailure("due_queue_heads")))
    return yield* Effect.forEach(rows, (row) =>
      decodeQueuedMessage(row, row.session_id).pipe(
        Effect.map((message) => ({ ...message, sessionId: row.session_id }))
      )
    )
  })

  const failQueued = Effect.fn("SqliteChatWriteStore.failQueued")(function* (input: {
    readonly sessionId: string
    readonly clientId: string
    readonly reason: string
  }) {
    const valid = yield* validateInput(
      Schema.Struct({
        sessionId: Schema.NonEmptyString,
        clientId: Schema.NonEmptyString,
        reason: Schema.NonEmptyString
      }),
      input,
      "fail_queued"
    )
    const failedAt = DateTime.formatIso(yield* DateTime.now)
    yield* writer
      .transactInteractive(
        sql`UPDATE session_queued_messages
          SET failed_reason = ${valid.reason}, failed_at = ${failedAt}
          WHERE session_id = ${valid.sessionId} AND client_id = ${valid.clientId}`
      )
      .pipe(Effect.mapError(mapFailure("fail_queued", { sessionId: valid.sessionId })))
  })

  return {
    enqueue,
    listQueued,
    cancelQueued,
    reorderQueued,
    dueQueueHeads,
    failQueued,
    onEnqueue
  }
}
