import type { SqlClient } from "effect/unstable/sql"
import { DateTime, Effect, Schema } from "effect"

import type { PersistenceDeps } from "./deps.js"
import {
  MEMORY_CAPTURE_POSITION,
  type MemoryCaptureBatchIdentity,
  MemoryCaptureBatchIdentitySchema,
  type MemoryCapturePosition,
  MemoryCaptureStore,
  MemoryCaptureStoreError,
  type MemoryCaptureWork
} from "../memory/store.js"
import { activeRunStatusList } from "./status-sets.js"
import { userChatSql } from "./chat-ownership.js"

const IdentityJson = Schema.fromJsonString(MemoryCaptureBatchIdentitySchema)

interface PositionColumns {
  readonly read_seq: number
  readonly read_offset: number | null
}

const columnsOf = (position: MemoryCapturePosition): PositionColumns => {
  switch (position._tag) {
    case MEMORY_CAPTURE_POSITION.Beginning:
      return { read_seq: -1, read_offset: null }
    case MEMORY_CAPTURE_POSITION.AfterSequence:
      return { read_seq: position.sequence, read_offset: null }
    case MEMORY_CAPTURE_POSITION.AtPosition:
      return { read_seq: position.progress.sequence, read_offset: position.progress.offset }
  }
}

const positionOf = (columns: PositionColumns) => {
  if (columns.read_seq < 0) return { _tag: MEMORY_CAPTURE_POSITION.Beginning }
  if (columns.read_offset === null)
    return { _tag: MEMORY_CAPTURE_POSITION.AfterSequence, sequence: columns.read_seq }
  return {
    _tag: MEMORY_CAPTURE_POSITION.AtPosition,
    progress: { sequence: columns.read_seq, offset: columns.read_offset }
  }
}

const encodeIdentity = (identity: MemoryCaptureBatchIdentity) =>
  Schema.encodeEffect(IdentityJson)(identity)

interface WorkRow extends PositionColumns {
  readonly session_id: string
  readonly through_seq: number
  readonly prepared_json: string | null
}

const listCaptureWork = Effect.fn("MemoryCapturePositions.listWork")(function* (
  sql: SqlClient.SqlClient,
  limit: number,
  older: boolean
) {
  const restedSince = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 1 }))
  const rows = yield* sql<WorkRow>`
    WITH ranges AS (
      SELECT unread.session_id, unread.read_seq, unread.read_offset, unread.prepared_json,
             unread.through_seq IS NULL AS open,
             CASE WHEN unread.prepared_cut_seq IS NULL
               THEN COALESCE(unread.through_seq, (SELECT MAX(seq) FROM session_messages AS message
                 WHERE message.session_id = unread.session_id))
               ELSE unread.prepared_cut_seq - 1 END AS through_seq,
             EXISTS (SELECT 1 FROM chat_runs AS run
               WHERE run.session_id = unread.session_id
                 AND run.status IN ${activeRunStatusList}) AS running
      FROM memory_capture_unread AS unread
      JOIN sessions AS session ON session.session_id = unread.session_id
      WHERE ${userChatSql("session")}
        AND json_extract(session.metadata, '$.aside.at') IS NULL
        AND (unread.through_seq IS NULL OR (${older ? 1 : 0} = 1
          AND (unread.tried_at IS NULL OR unread.tried_at <= ${restedSince})))
    )
    SELECT session_id, read_seq, read_offset, prepared_json, through_seq FROM ranges
    WHERE through_seq IS NOT NULL
      AND (prepared_json IS NOT NULL
        OR ((open = 0 OR running = 0) AND (through_seq > read_seq OR read_offset IS NOT NULL)))
    ORDER BY prepared_json IS NULL, open = 0,
      (SELECT created_at FROM session_messages AS message
        WHERE message.session_id = ranges.session_id
          AND message.seq > ranges.read_seq - (ranges.read_offset IS NOT NULL)
        ORDER BY message.seq LIMIT 1),
      session_id
    LIMIT ${limit}`
  return yield* Effect.forEach(
    rows,
    Effect.fn("MemoryCapturePositions.decodeWork")(function* (row: (typeof rows)[number]) {
      return {
        sessionId: row.session_id,
        position: positionOf(row),
        throughSequence: row.through_seq,
        prepared:
          row.prepared_json === null
            ? undefined
            : yield* Schema.decodeUnknownEffect(IdentityJson)(row.prepared_json)
      } satisfies MemoryCaptureWork
    })
  )
})

const endOf = Effect.fn("MemoryCapturePositions.endOf")(function* (
  sql: SqlClient.SqlClient,
  batch: MemoryCaptureBatchIdentity,
  encoded: string
) {
  const start = columnsOf(batch.start)
  const end = columnsOf(batch.end)
  const [row] = yield* sql<{
    readonly range_id: number
    readonly prepared_json: string | null
    readonly prepared_cut_seq: number | null
    readonly end_holds: number
  }>`
    SELECT range_id, prepared_json, prepared_cut_seq,
           EXISTS (SELECT 1 FROM session_messages AS message
             WHERE message.session_id = unread.session_id AND message.seq = ${end.read_seq}
               AND message.message_id = ${batch.endMessageId}) AS end_holds
    FROM memory_capture_unread AS unread
    WHERE session_id = ${batch.sessionId} AND read_seq = ${start.read_seq}
      AND COALESCE(read_offset, 0) = ${start.read_offset ?? 0}`
  if (row === undefined) return undefined
  if (row.prepared_json === encoded && row.prepared_cut_seq !== null)
    return { rangeId: row.range_id, end: { read_seq: row.prepared_cut_seq - 1, read_offset: null } }
  if (row.end_holds === 1 && (row.prepared_json === null || row.prepared_json === encoded))
    return { rangeId: row.range_id, end }
  return undefined
})

const moveRange = Effect.fn("MemoryCapturePositions.move")(function* (
  sql: SqlClient.SqlClient,
  range: { readonly rangeId: number; readonly end: PositionColumns }
) {
  const { end } = range
  yield* sql`DELETE FROM memory_capture_unread
    WHERE range_id = ${range.rangeId} AND ${end.read_offset === null ? 1 : 0} = 1
      AND through_seq <= ${end.read_seq}`
  yield* sql`UPDATE memory_capture_unread
    SET read_seq = ${end.read_seq}, read_offset = ${end.read_offset}, prepared_json = NULL,
      prepared_cut_seq = NULL, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
    WHERE range_id = ${range.rangeId}`
})

const prepareCapture = Effect.fn("MemoryCapturePositions.prepare")(function* (
  sql: SqlClient.SqlClient,
  batch: MemoryCaptureBatchIdentity
) {
  const encoded = yield* encodeIdentity(batch)
  const range = yield* endOf(sql, batch, encoded)
  if (range === undefined) return "superseded"
  yield* sql`UPDATE memory_capture_unread SET prepared_json = ${encoded},
    updated_at = ${DateTime.formatIso(yield* DateTime.now)} WHERE range_id = ${range.rangeId}`
  return "moved"
})

const advanceCapture = Effect.fn("MemoryCapturePositions.advance")(function* (
  sql: SqlClient.SqlClient,
  batch: MemoryCaptureBatchIdentity
) {
  const range = yield* endOf(sql, batch, yield* encodeIdentity(batch))
  if (range === undefined) return "superseded"
  yield* moveRange(sql, range)
  return "moved"
})

const skipCapture = Effect.fn("MemoryCapturePositions.skip")(function* (
  sql: SqlClient.SqlClient,
  batch: MemoryCaptureBatchIdentity
) {
  const range = yield* endOf(sql, batch, yield* encodeIdentity(batch))
  if (range === undefined) return "superseded"
  yield* moveRange(sql, range)
  const start = columnsOf(batch.start)
  const now = DateTime.formatIso(yield* DateTime.now)
  yield* sql`INSERT INTO memory_capture_unread
      (session_id, read_seq, read_offset, through_seq, tried_at, updated_at)
    VALUES (${batch.sessionId}, ${start.read_seq}, ${start.read_offset}, ${range.end.read_seq}, ${now}, ${now})`
  return "moved"
})

export const startCaptureAfterCopies = Effect.fn("MemoryCapturePositions.start")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const now = DateTime.formatIso(yield* DateTime.now)
  yield* sql`
    INSERT INTO memory_capture_unread (session_id, read_seq, updated_at)
    VALUES (${sessionId},
      COALESCE((SELECT MAX(seq) FROM session_messages WHERE session_id = ${sessionId}), -1), ${now})
    ON CONFLICT(session_id) WHERE through_seq IS NULL DO UPDATE SET
      read_seq = excluded.read_seq, read_offset = NULL, prepared_json = NULL,
      prepared_cut_seq = NULL, updated_at = excluded.updated_at`
})

export const copyIntoOwnerChat = Effect.fn("MemoryCapturePositions.copyIntoOwnerChat")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly from: string; readonly to: string; readonly throughSeq: number }
) {
  yield* sql`
    INSERT INTO session_messages (
      session_id, message_id, seq, role, message_json, client_id, created_at, search_text, author
    )
    SELECT ${input.to}, message_id, ROW_NUMBER() OVER (ORDER BY seq) - 1,
           role, message_json, client_id, created_at, search_text, author
    FROM session_messages WHERE session_id = ${input.from} AND seq <= ${input.throughSeq}
    ORDER BY seq ASC`
  yield* startCaptureAfterCopies(sql, input.to)
})

const captureFailed =
  (operation: MemoryCaptureStoreError["operation"], message: string, sessionId?: string) =>
  (cause: unknown) =>
    new MemoryCaptureStoreError({
      operation,
      message,
      ...(sessionId === undefined ? {} : { sessionId }),
      cause
    })

export const makeMemoryCaptureStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): MemoryCaptureStore["Service"] => {
  const move = (
    operation: "prepare" | "advance" | "skip",
    write: typeof prepareCapture,
    message: string
  ) =>
    Effect.fn(`SqliteMemoryCaptureStore.${operation}`)(function* (
      batch: MemoryCaptureBatchIdentity
    ) {
      const valid = yield* Schema.decodeUnknownEffect(MemoryCaptureBatchIdentitySchema)(batch).pipe(
        Effect.mapError(captureFailed(operation, "Invalid Memory capture batch", batch.sessionId))
      )
      return yield* writer
        .transact(write(writer.sql, valid))
        .pipe(Effect.mapError(captureFailed(operation, message, valid.sessionId)))
    })

  return MemoryCaptureStore.of({
    listWork: Effect.fn("SqliteMemoryCaptureStore.listWork")(function* (older: boolean, limit = 8) {
      const valid = yield* Schema.decodeUnknownEffect(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
      )(limit).pipe(Effect.mapError(captureFailed("list", "Invalid Memory capture page limit")))
      return yield* listCaptureWork(writer.sql, valid, older).pipe(
        Effect.mapError(captureFailed("list", "Could not list Memory capture work"))
      )
    }),
    prepare: move("prepare", prepareCapture, "Could not prepare a Memory capture batch"),
    advance: move("advance", advanceCapture, "Could not advance Memory capture"),
    skip: move("skip", skipCapture, "Could not skip a Memory capture batch")
  })
}
