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
import {
  mismatchedChunk,
  type StoredWikiEmbeddingChunk,
  WIKI_INDEX_ROLE,
  type WikiEmbeddingIndexRecord,
  type WikiEmbeddingPageState,
  type WikiEmbeddingPageWrite,
  WikiEmbeddingPageWriteSchema,
  WikiEmbeddingStore,
  WikiEmbeddingStoreError
} from "../memory/embedding-store.js"
import { userChatSql } from "./chat-ownership.js"

const error = (
  operation: WikiEmbeddingStoreError["operation"],
  message: string,
  input?: { readonly pageId?: string; readonly cause?: unknown }
) =>
  new WikiEmbeddingStoreError({
    operation,
    message,
    ...(input?.pageId === undefined ? {} : { pageId: input.pageId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause })
  })

const IndexRowSchema = Schema.Struct({
  index_version: Schema.NonEmptyString,
  model_id: Schema.NonEmptyString,
  dimensions: Schema.Int.check(Schema.isGreaterThan(0)),
  role: Schema.Literals(Object.values(WIKI_INDEX_ROLE)),
  started_at: Schema.NonEmptyString
})

const PageRowSchema = Schema.Struct({
  page_id: Schema.NonEmptyString,
  page_version: Schema.NonEmptyString
})

const ChunkRowSchema = Schema.Struct({
  ...PageRowSchema.fields,
  chunk_index: Schema.Natural,
  chunk_text: Schema.NonEmptyString,
  embedding: Schema.Uint8Array
})

const SizeRowSchema = Schema.Struct({
  index_version: Schema.NonEmptyString,
  bytes: Schema.Natural
})

const IndexInputSchema = Schema.Struct({
  indexVersion: Schema.NonEmptyString,
  modelId: Schema.NonEmptyString,
  dimensions: Schema.Int.check(Schema.isGreaterThan(0)),
  startedAt: Schema.NonEmptyString
})

export const makeWikiEmbeddingStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): WikiEmbeddingStore["Service"] => {
  const sql = writer.sql

  const readIndexes = Effect.fn("SqliteWikiEmbeddingStore.readIndexes")(function* (
    operation: WikiEmbeddingStoreError["operation"]
  ) {
    const rows = yield* sql`
      SELECT index_version, model_id, dimensions, role, started_at
      FROM search.wiki_embedding_indexes
      ORDER BY role DESC
    `.pipe(
      Effect.mapError((cause) =>
        error(operation, "Could not read Wiki embedding indexes", { cause })
      )
    )
    const valid = yield* Schema.decodeUnknownEffect(Schema.Array(IndexRowSchema))(rows).pipe(
      Effect.mapError((cause) =>
        error(operation, "Stored Wiki embedding indexes are corrupt", { cause })
      )
    )
    return valid.map((row): WikiEmbeddingIndexRecord => ({
      indexVersion: row.index_version,
      modelId: row.model_id,
      dimensions: row.dimensions,
      role: row.role,
      startedAt: row.started_at
    }))
  })

  const indexes = () => readIndexes("indexes")

  const sizes = Effect.fn("SqliteWikiEmbeddingStore.sizes")(function* () {
    const rows = yield* sql`
      SELECT index_version, SUM(length(embedding) + length(CAST(chunk_text AS BLOB))) AS bytes
      FROM search.wiki_embedding_chunks
      GROUP BY index_version
    `.pipe(
      Effect.mapError((cause) =>
        error("sizes", "Could not measure Wiki embedding indexes", { cause })
      )
    )
    const valid = yield* Schema.decodeUnknownEffect(Schema.Array(SizeRowSchema))(rows).pipe(
      Effect.mapError((cause) =>
        error("sizes", "Stored Wiki embedding sizes are corrupt", { cause })
      )
    )
    return new Map(valid.map((row) => [row.index_version, row.bytes] as const))
  })

  const openBuilding = Effect.fn("SqliteWikiEmbeddingStore.openBuilding")(function* (
    input: Omit<WikiEmbeddingIndexRecord, "role">
  ) {
    const valid = yield* Schema.decodeUnknownEffect(IndexInputSchema)(input).pipe(
      Effect.mapError((cause) => error("open", "Invalid Wiki embedding index", { cause }))
    )
    yield* writer
      .transact(
        Effect.gen(function* () {
          yield* sql`DELETE FROM search.wiki_embedding_indexes WHERE role = 'building'`
          yield* sql`
            INSERT INTO search.wiki_embedding_indexes
              (index_version, model_id, dimensions, role, started_at)
            VALUES (${valid.indexVersion}, ${valid.modelId}, ${valid.dimensions}, 'building',
              ${valid.startedAt})
          `
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          error("open", "Could not open a Wiki embedding index", { cause })
        )
      )
  })

  const promote = Effect.fn("SqliteWikiEmbeddingStore.promote")(function* (indexVersion: string) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const building = yield* sql<{ readonly index_version: string }>`
            SELECT index_version FROM search.wiki_embedding_indexes
            WHERE index_version = ${indexVersion} AND role = 'building'
          `
          if (building.length === 0)
            return yield* error("promote", "The Wiki embedding index is not being built")
          yield* sql`DELETE FROM search.wiki_embedding_indexes WHERE role = 'serving'`
          yield* sql`
            UPDATE search.wiki_embedding_indexes SET role = 'serving'
            WHERE index_version = ${indexVersion}
          `
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof WikiEmbeddingStoreError
            ? cause
            : error("promote", "Could not switch the Wiki embedding index", { cause })
        )
      )
  })

  const drop = Effect.fn("SqliteWikiEmbeddingStore.drop")(function* (indexVersion: string) {
    yield* writer
      .run(sql`DELETE FROM search.wiki_embedding_indexes WHERE index_version = ${indexVersion}`)
      .pipe(
        Effect.mapError((cause) =>
          error("drop", "Could not delete a Wiki embedding index", { cause })
        )
      )
  })

  const pages = Effect.fn("SqliteWikiEmbeddingStore.pages")(function* (indexVersion: string) {
    const rows = yield* sql`
      SELECT page_id, page_version FROM search.wiki_embedding_pages
      WHERE index_version = ${indexVersion}
      ORDER BY page_id
    `.pipe(
      Effect.mapError((cause) => error("pages", "Could not read Wiki embedding state", { cause }))
    )
    const valid = yield* Schema.decodeUnknownEffect(Schema.Array(PageRowSchema))(rows).pipe(
      Effect.mapError((cause) =>
        error("pages", "Stored Wiki embedding state is corrupt", { cause })
      )
    )
    return valid.map((row): WikiEmbeddingPageState => ({
      pageId: row.page_id,
      pageVersion: row.page_version
    }))
  })

  const replacePage = Effect.fn("SqliteWikiEmbeddingStore.replacePage")(function* (
    input: WikiEmbeddingPageWrite
  ) {
    const valid = yield* Schema.decodeUnknownEffect(WikiEmbeddingPageWriteSchema)(input).pipe(
      Effect.mapError((cause) =>
        error("replace", "Invalid Wiki embedding page", { pageId: input.pageId, cause })
      )
    )
    const index = (yield* readIndexes("replace")).find(
      (candidate) => candidate.indexVersion === valid.indexVersion
    )
    if (index === undefined)
      return yield* error("replace", "The Wiki embedding index does not exist", {
        pageId: valid.pageId
      })
    const mismatch = mismatchedChunk(valid, index.dimensions)
    if (mismatch !== undefined)
      return yield* error(
        "replace",
        `Chunk ${String(mismatch)} does not have ${String(index.dimensions)} dimensions`,
        { pageId: valid.pageId }
      )
    yield* writer
      .transact(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM search.wiki_embedding_pages
            WHERE index_version = ${valid.indexVersion} AND page_id = ${valid.pageId}
          `
          yield* sql`
            INSERT INTO search.wiki_embedding_pages (index_version, page_id, page_version)
            VALUES (${valid.indexVersion}, ${valid.pageId}, ${valid.pageVersion})
          `
          yield* Effect.forEach(
            valid.chunks,
            (chunk) => sql`
              INSERT INTO search.wiki_embedding_chunks
                (index_version, page_id, chunk_index, chunk_text, embedding)
              VALUES (${valid.indexVersion}, ${valid.pageId}, ${chunk.chunkIndex},
                ${chunk.chunkText}, ${chunk.embedding})
            `,
            { discard: true }
          )
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          error("replace", "Could not replace Wiki embeddings", { pageId: valid.pageId, cause })
        )
      )
  })

  const deletePages = Effect.fn("SqliteWikiEmbeddingStore.deletePages")(function* (
    indexVersion: string,
    pageIds: ReadonlyArray<string>
  ) {
    if (pageIds.length === 0) return
    yield* writer
      .transact(
        Effect.forEach(
          [...new Set(pageIds)],
          (pageId) => sql`
            DELETE FROM search.wiki_embedding_pages
            WHERE index_version = ${indexVersion} AND page_id = ${pageId}
          `,
          { discard: true }
        )
      )
      .pipe(
        Effect.mapError((cause) =>
          error("delete", "Could not delete stale Wiki embeddings", { cause })
        )
      )
  })

  const list = Effect.fn("SqliteWikiEmbeddingStore.list")(function* (indexVersion: string) {
    const rows = yield* sql`
      SELECT chunk.page_id, page.page_version, chunk.chunk_index, chunk.chunk_text, chunk.embedding
      FROM search.wiki_embedding_chunks AS chunk
      JOIN search.wiki_embedding_pages AS page
        ON page.index_version = chunk.index_version AND page.page_id = chunk.page_id
      WHERE chunk.index_version = ${indexVersion}
      ORDER BY chunk.page_id, chunk.chunk_index
    `.pipe(Effect.mapError((cause) => error("list", "Could not read Wiki embeddings", { cause })))
    const valid = yield* Schema.decodeUnknownEffect(Schema.Array(ChunkRowSchema))(rows).pipe(
      Effect.mapError((cause) => error("list", "Stored Wiki embeddings are corrupt", { cause }))
    )
    return valid.map((row): StoredWikiEmbeddingChunk => ({
      pageId: row.page_id,
      pageVersion: row.page_version,
      chunkIndex: row.chunk_index,
      chunkText: row.chunk_text,
      embedding: Uint8Array.from(row.embedding)
    }))
  })

  return WikiEmbeddingStore.of({
    indexes,
    sizes,
    openBuilding,
    promote,
    drop,
    pages,
    replacePage,
    deletePages,
    list
  })
}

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
      SELECT unread.session_id,
             unread.read_seq,
             unread.read_offset,
             unread.prepared_json,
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
        AND (unread.through_seq IS NULL OR (${older ? 1 : 0} = 1
          AND (unread.tried_at IS NULL OR unread.tried_at <= ${restedSince})))
    )
    SELECT session_id, read_seq, read_offset, prepared_json, through_seq
    FROM ranges
    WHERE through_seq IS NOT NULL
      AND (prepared_json IS NOT NULL
        OR ((open = 0 OR running = 0) AND (through_seq > read_seq OR read_offset IS NOT NULL)))
    ORDER BY prepared_json IS NULL, open = 0,
      (SELECT created_at FROM session_messages AS message
        WHERE message.session_id = ranges.session_id
          AND message.seq > ranges.read_seq - (ranges.read_offset IS NOT NULL)
        ORDER BY message.seq LIMIT 1),
      session_id
    LIMIT ${limit}
  `
  return yield* Effect.forEach(
    rows,
    Effect.fn("MemoryCapturePositions.workRow")(function* (row) {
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

interface StoredRange {
  readonly range_id: number
  readonly prepared_json: string | null
  readonly prepared_cut_seq: number | null
  readonly end_holds: number
}

const endOf = Effect.fn("MemoryCapturePositions.endOf")(function* (
  sql: SqlClient.SqlClient,
  batch: MemoryCaptureBatchIdentity,
  encoded: string
) {
  const start = columnsOf(batch.start)
  const end = columnsOf(batch.end)
  const [row] = yield* sql<StoredRange>`
    SELECT range_id, prepared_json, prepared_cut_seq,
           EXISTS (SELECT 1 FROM session_messages AS message
             WHERE message.session_id = unread.session_id AND message.seq = ${end.read_seq}
               AND message.message_id = ${batch.endMessageId}) AS end_holds
    FROM memory_capture_unread AS unread
    WHERE session_id = ${batch.sessionId} AND read_seq = ${start.read_seq}
      AND COALESCE(read_offset, 0) = ${start.read_offset ?? 0}
  `
  if (row === undefined) return undefined
  if (row.prepared_json === encoded && row.prepared_cut_seq !== null)
    return { rangeId: row.range_id, end: { read_seq: row.prepared_cut_seq - 1, read_offset: null } }
  if (row.end_holds === 1 && (row.prepared_json === null || row.prepared_json === encoded))
    return { rangeId: row.range_id, end }
  return undefined
})

const prepareCapture = Effect.fn("MemoryCapturePositions.prepare")(function* (
  sql: SqlClient.SqlClient,
  batch: MemoryCaptureBatchIdentity
) {
  const encoded = yield* encodeIdentity(batch)
  const range = yield* endOf(sql, batch, encoded)
  if (range === undefined) return "superseded"
  const now = DateTime.formatIso(yield* DateTime.now)
  yield* sql`
    UPDATE memory_capture_unread SET prepared_json = ${encoded}, updated_at = ${now}
    WHERE range_id = ${range.rangeId}
  `
  return "moved"
})

const moveRange = Effect.fn("MemoryCapturePositions.move")(function* (
  sql: SqlClient.SqlClient,
  range: { readonly rangeId: number; readonly end: PositionColumns }
) {
  const { end } = range
  yield* sql`
    DELETE FROM memory_capture_unread
    WHERE range_id = ${range.rangeId} AND ${end.read_offset === null ? 1 : 0} = 1
      AND through_seq <= ${end.read_seq}
  `
  yield* sql`
    UPDATE memory_capture_unread
    SET read_seq = ${end.read_seq}, read_offset = ${end.read_offset}, prepared_json = NULL,
      prepared_cut_seq = NULL, updated_at = ${DateTime.formatIso(yield* DateTime.now)}
    WHERE range_id = ${range.rangeId}
  `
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
  yield* sql`
    INSERT INTO memory_capture_unread
      (session_id, read_seq, read_offset, through_seq, tried_at, updated_at)
    VALUES (${batch.sessionId}, ${start.read_seq}, ${start.read_offset}, ${range.end.read_seq},
      ${now}, ${now})
  `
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
      COALESCE((SELECT MAX(seq) FROM session_messages WHERE session_id = ${sessionId}), -1),
      ${now})
    ON CONFLICT(session_id) WHERE through_seq IS NULL DO UPDATE SET
      read_seq = excluded.read_seq, read_offset = NULL, prepared_json = NULL,
      prepared_cut_seq = NULL, updated_at = excluded.updated_at
  `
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
      FROM session_messages
      WHERE session_id = ${input.from} AND seq <= ${input.throughSeq}
      ORDER BY seq ASC
    `
  yield* startCaptureAfterCopies(sql, input.to)
})

const failed =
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
  const listWork = Effect.fn("SqliteMemoryCaptureStore.listWork")(function* (
    older: boolean,
    limit = 8
  ) {
    const valid = yield* Schema.decodeUnknownEffect(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))
    )(limit).pipe(Effect.mapError(failed("list", "Invalid Memory capture page limit")))
    return yield* listCaptureWork(writer.sql, valid, older).pipe(
      Effect.mapError(failed("list", "Could not list Memory capture work"))
    )
  })

  const move = (
    operation: "prepare" | "advance" | "skip",
    write: typeof prepareCapture,
    message: string
  ) =>
    Effect.fn(`SqliteMemoryCaptureStore.${operation}`)(function* (
      batch: MemoryCaptureBatchIdentity
    ) {
      const valid = yield* Schema.decodeUnknownEffect(MemoryCaptureBatchIdentitySchema)(batch).pipe(
        Effect.mapError(failed(operation, "Invalid Memory capture batch", batch.sessionId))
      )
      return yield* writer
        .transact(write(writer.sql, valid))
        .pipe(Effect.mapError(failed(operation, message, valid.sessionId)))
    })

  return MemoryCaptureStore.of({
    listWork,
    prepare: move("prepare", prepareCapture, "Could not prepare a Memory capture batch"),
    advance: move("advance", advanceCapture, "Could not advance Memory capture"),
    skip: move("skip", skipCapture, "Could not skip a Memory capture batch")
  })
}
