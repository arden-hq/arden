import type { SqlClient, Statement } from "effect/unstable/sql"
import { Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { TOOL_COUNT_NAME, type TurnToolCallCount } from "@arden-hq/protocol/chat"

import type { PersistenceDeps } from "./deps.js"
import { RunOriginSchema } from "../runs/stored-context.js"
import {
  StoredMessageEnvelopeSchema,
  TRANSCRIPT_RESULT_PREVIEW_CHARS,
  type TranscriptMessageRecord,
  TranscriptMessageRecordSchema,
  type TranscriptPageQuery,
  TranscriptPageQuerySchema,
  TranscriptPageSchema,
  type TranscriptTurnWorkPageQuery,
  TranscriptTurnWorkPageQuerySchema
} from "../transcript/model.js"
import {
  TRANSCRIPT_RESULT_VIEW,
  TranscriptDataCorruptionError,
  TranscriptQueries,
  TranscriptQueryError,
  type TranscriptResultView
} from "../transcript/queries.js"
import { agentResultPresentation, agentResultPresentations } from "./agent-result-presentation.js"
import { decodeJson } from "./json.js"
import { makeTranscriptSearches } from "./transcript-search.js"
import {
  conversationCallPredicate,
  conversationMessagePredicate,
  hiddenChatToolPredicate,
  makeOwnerMessagesAfter,
  makeOwnerWordsIn,
  makeToolResultInSession,
  messageTurnIdSql,
  toolWorkCarrierMessagePredicate,
  type TranscriptRow,
  workCarrierMessagePredicate
} from "./turns.js"

interface SequenceRow {
  readonly seq: number
}

const queryError = (
  operation: "resolve" | "page",
  sessionId: string,
  message: string,
  cause?: unknown
) =>
  new TranscriptQueryError({
    operation,
    sessionId,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const corruption = (sessionId: string, message: string, cause?: unknown) =>
  new TranscriptDataCorruptionError({
    sessionId,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const preserveTranscriptError =
  (operation: "resolve" | "page", sessionId: string, message: string) => (cause: unknown) =>
    cause instanceof TranscriptQueryError || cause instanceof TranscriptDataCorruptionError
      ? cause
      : queryError(operation, sessionId, message, cause)

const decodeRowWithAgentResult = Effect.fn("SqliteTranscriptQueries.decodeRowWithAgentResult")(
  function* (
    row: TranscriptRow,
    agentResult: Effect.Success<ReturnType<typeof agentResultPresentation>>
  ) {
    const envelope = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
      Effect.mapError((cause) =>
        corruption(row.session_id, "Transcript message JSON is corrupt", cause)
      )
    )
    const createdAt = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
      row.created_at
    ).pipe(
      Effect.mapError((cause) =>
        corruption(row.session_id, "Transcript message timestamp is corrupt", cause)
      )
    )
    return yield* Schema.decodeUnknownEffect(TranscriptMessageRecordSchema)({
      sessionId: row.session_id,
      messageId: row.message_id,
      sequence: row.seq,
      role: row.role,
      clientId: row.client_id,
      createdAt,
      envelope: agentResult === undefined ? envelope : { ...envelope, agent_result: agentResult }
    }).pipe(
      Effect.mapError((cause) =>
        corruption(row.session_id, "Transcript message row is corrupt", cause)
      )
    )
  }
)

const makeDecodeRow = (sql: PersistenceDeps["reader"]) =>
  Effect.fn("SqliteTranscriptQueries.decodeRow")(function* (row: TranscriptRow) {
    const agentResult =
      row.role === ROLE.interaction
        ? yield* agentResultPresentation(sql, row.session_id, row.message_id).pipe(
            Effect.mapError((cause) =>
              corruption(row.session_id, "Could not read agent result", cause)
            )
          )
        : undefined
    return yield* decodeRowWithAgentResult(row, agentResult)
  })

const makeDecodeRows = (sql: PersistenceDeps["reader"]) =>
  Effect.fn("SqliteTranscriptQueries.decodeRows")(function* (
    sessionId: string,
    rows: ReadonlyArray<TranscriptRow>
  ) {
    const interactionIds = rows
      .filter((row) => row.role === ROLE.interaction)
      .map((row) => row.message_id)
    const agentResults =
      interactionIds.length === 0
        ? undefined
        : yield* agentResultPresentations(sql, sessionId, interactionIds).pipe(
            Effect.mapError((cause) => corruption(sessionId, "Could not read agent result", cause))
          )
    return yield* Effect.forEach(rows, (row) =>
      decodeRowWithAgentResult(
        row,
        row.role === ROLE.interaction ? agentResults?.get(row.message_id) : undefined
      )
    )
  })

interface ToolCallCountRow {
  readonly turn_id: string
  readonly name: string
  readonly display_name: string | null
  readonly count: number
  readonly rejected: number
  readonly seqs: string
}

const makeToolCallCounts = (
  sql: SqlClient.SqlClient,
  conversationCall: Statement.Fragment,
  hiddenChatTool: Statement.Fragment
) =>
  Effect.fn("SqliteTranscriptQueries.toolCallCounts")(function* (
    sessionId: string,
    turnIds: ReadonlyArray<string>
  ) {
    const counts = new Map<string, Array<TurnToolCallCount>>()
    if (turnIds.length === 0) return counts
    const rows = yield* sql<ToolCallCountRow>`
      SELECT turn_id, name, display_name, COUNT(*) AS count, SUM(rejected) AS rejected,
             group_concat(seq) AS seqs
      FROM (
        SELECT t.turn_id AS turn_id,
               json_extract(call.value, '$.function.name') AS name,
               json_extract(call.value, '$.display_name') AS display_name,
               m.seq AS seq,
               EXISTS (
                 SELECT 1 FROM pending_approvals AS a
                 WHERE a.session_id = t.session_id
                   AND a.tool_call_id = json_extract(call.value, '$.id')
                   AND a.kind = 'tool_approval' AND a.status = 'rejected'
               ) AS rejected
        FROM session_turns AS t
        CROSS JOIN session_messages AS m
          ON m.session_id = t.session_id AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
        JOIN json_each(m.message_json, '$.tool_calls') AS call
        WHERE t.session_id = ${sessionId} AND t.turn_id IN ${sql.in(turnIds)}
          AND m.role = ${ROLE.assistant} AND ${messageTurnIdSql(sql, "m")} = t.turn_id
          AND NOT ${conversationCall}
          AND NOT ${hiddenChatTool}
        UNION ALL
        SELECT t.turn_id, json_extract(call.value, '$.name'), NULL, m.seq, 0
        FROM session_turns AS t
        CROSS JOIN session_messages AS m
          ON m.session_id = t.session_id AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
        JOIN json_each(m.message_json, '$.provider_tool_calls') AS call
        WHERE t.session_id = ${sessionId} AND t.turn_id IN ${sql.in(turnIds)}
          AND m.role = ${ROLE.assistant} AND ${messageTurnIdSql(sql, "m")} = t.turn_id
      )
      WHERE name IS NOT NULL
      GROUP BY turn_id, name, display_name
      ORDER BY turn_id, MIN(seq), name`.pipe(
      Effect.mapError((cause) =>
        queryError("page", sessionId, "Could not count turn tool calls", cause)
      )
    )
    for (const row of rows) {
      const list = counts.get(row.turn_id) ?? []
      list.push({
        name: row.name,
        display_name:
          row.display_name === null
            ? { kind: TOOL_COUNT_NAME.unnamed }
            : { kind: TOOL_COUNT_NAME.named, text: row.display_name },
        count: row.count,
        rejected: row.rejected,
        seqs: row.seqs
          .split(",")
          .map(Number)
          .sort((a, b) => a - b)
      })
      counts.set(row.turn_id, list)
    }
    return counts
  })

const buildPage = Effect.fn("SqliteTranscriptQueries.buildPage")(function* (
  decodeRows: ReturnType<typeof makeDecodeRows>,
  sessionId: string,
  rows: ReadonlyArray<TranscriptRow>,
  hasMore: (bound: { readonly first: number; readonly last: number }) => Effect.Effect<
    {
      readonly before: boolean
      readonly after: boolean
    },
    unknown
  >,
  corruptMessage: string
) {
  const records: ReadonlyArray<TranscriptMessageRecord> = yield* decodeRows(sessionId, rows)
  const firstSequence = records[0]?.sequence ?? null
  const lastSequence = records[records.length - 1]?.sequence ?? null
  const edges =
    firstSequence === null || lastSequence === null
      ? { before: false, after: false }
      : yield* hasMore({ first: firstSequence, last: lastSequence })
  return yield* Schema.decodeUnknownEffect(TranscriptPageSchema)({
    records,
    hasMoreBefore: edges.before,
    hasMoreAfter: edges.after,
    firstSequence,
    lastSequence
  }).pipe(Effect.mapError((cause) => corruption(sessionId, corruptMessage, cause)))
})

export const makeTranscriptQueries = ({
  reader,
  writer
}: Pick<PersistenceDeps, "reader" | "writer">): TranscriptQueries["Service"] => {
  const sql = reader
  const conversationPredicate = conversationMessagePredicate(sql)
  const workCarrierPredicate = workCarrierMessagePredicate(sql)
  const toolWorkCarrierPredicate = toolWorkCarrierMessagePredicate(sql)
  const decodeRow = makeDecodeRow(sql)
  const decodeRows = makeDecodeRows(sql)

  const turnWorkFromWhere = (sessionId: string, turnId: string) => sql`
    FROM session_turns AS t
    JOIN session_messages AS m
      ON m.session_id = t.session_id AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
    WHERE t.session_id = ${sessionId} AND t.turn_id = ${turnId}
      AND ${messageTurnIdSql(sql, "m")} = ${turnId} AND ${workCarrierPredicate}`

  const selectCols = sql`m.session_id, m.message_id, m.seq, m.role, m.message_json, m.client_id, m.created_at`

  const page = (input: TranscriptPageQuery) =>
    Effect.gen(function* () {
      const query = yield* Schema.decodeUnknownEffect(TranscriptPageQuerySchema)(input).pipe(
        Effect.mapError((cause) =>
          queryError("page", input.sessionId, "Invalid transcript page query", cause)
        )
      )
      const excluded = query.excludeRoles
      const included = query.includeRoles
      const excludeClause =
        excluded === undefined || excluded.length === 0
          ? sql``
          : sql`AND m.role NOT IN ${sql.in(excluded)}`
      const includeClause =
        included === undefined || included.length === 0
          ? sql``
          : sql`AND m.role IN ${sql.in(included)}`
      const roleFilter = sql`${excludeClause} ${includeClause}`
      const rows: ReadonlyArray<TranscriptRow> = yield* TranscriptPageQuerySchema.match(query, {
        Latest: (q) =>
          sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} ${roleFilter} ORDER BY m.seq DESC LIMIT ${q.limit}`.pipe(
            Effect.map((items) => Array.from(items).reverse())
          ),
        Before: (q) =>
          sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} AND m.seq < ${q.sequence} ${roleFilter}
            ORDER BY m.seq DESC LIMIT ${q.limit}`.pipe(
            Effect.map((items) => Array.from(items).reverse())
          ),
        After: (q) =>
          sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} AND m.seq > ${q.sequence} ${roleFilter}
            ORDER BY m.seq ASC LIMIT ${q.limit}`,
        Around: Effect.fn("SqliteTranscriptQueries.pageAround")(function* (q) {
          const [counts] = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} ${roleFilter}`
          const [beforeCounts] = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} AND m.seq <= ${q.sequence} ${roleFilter}`
          const centered = Math.max(0, (beforeCounts?.count ?? 0) - Math.floor(q.limit / 2) - 1)
          const offset = Math.min(centered, Math.max(0, (counts?.count ?? 0) - q.limit))
          return yield* sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} ${roleFilter}
            ORDER BY m.seq ASC LIMIT ${q.limit} OFFSET ${offset}`
        })
      })
      return yield* buildPage(
        decodeRows,
        query.sessionId,
        rows,
        ({ first, last }) =>
          Effect.all({
            before:
              sql`SELECT 1 FROM session_messages AS m WHERE m.session_id = ${query.sessionId} AND m.seq < ${first} ${roleFilter} LIMIT 1`.pipe(
                Effect.map((r) => r.length > 0)
              ),
            after:
              sql`SELECT 1 FROM session_messages AS m WHERE m.session_id = ${query.sessionId} AND m.seq > ${last} ${roleFilter} LIMIT 1`.pipe(
                Effect.map((r) => r.length > 0)
              )
          }),
        "Transcript page is corrupt"
      )
    }).pipe(
      Effect.mapError(
        preserveTranscriptError("page", input.sessionId, "Could not read transcript page")
      )
    )

  const conversationAround = Effect.fn("SqliteTranscriptQueries.conversationAround")(function* (
    query: Extract<TranscriptPageQuery, { readonly _tag: "Around" }>
  ) {
    const [counts] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM session_messages AS m
      WHERE m.session_id = ${query.sessionId} AND ${conversationPredicate}`
    const [beforeCounts] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM session_messages AS m
      WHERE m.session_id = ${query.sessionId} AND m.seq <= ${query.sequence} AND ${conversationPredicate}`
    const centered = Math.max(0, (beforeCounts?.count ?? 0) - Math.floor(query.limit / 2) - 1)
    const offset = Math.min(centered, Math.max(0, (counts?.count ?? 0) - query.limit))
    return yield* sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
      WHERE m.session_id = ${query.sessionId} AND ${conversationPredicate}
      ORDER BY m.seq ASC LIMIT ${query.limit} OFFSET ${offset}`
  })

  const conversationPage = (input: TranscriptPageQuery) =>
    Effect.gen(function* () {
      const query = yield* Schema.decodeUnknownEffect(TranscriptPageQuerySchema)(input).pipe(
        Effect.mapError((cause) =>
          queryError("page", input.sessionId, "Invalid conversation page query", cause)
        )
      )
      const rows: ReadonlyArray<TranscriptRow> = yield* TranscriptPageQuerySchema.match(query, {
        Latest: (q) =>
          sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} AND ${conversationPredicate}
            ORDER BY m.seq DESC LIMIT ${q.limit}`.pipe(
            Effect.map((items) => Array.from(items).reverse())
          ),
        Before: (q) =>
          sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} AND m.seq < ${q.sequence} AND ${conversationPredicate}
            ORDER BY m.seq DESC LIMIT ${q.limit}`.pipe(
            Effect.map((items) => Array.from(items).reverse())
          ),
        After: (q) =>
          sql<TranscriptRow>`SELECT ${selectCols} FROM session_messages AS m
            WHERE m.session_id = ${q.sessionId} AND m.seq > ${q.sequence} AND ${conversationPredicate}
            ORDER BY m.seq ASC LIMIT ${q.limit}`,
        Around: conversationAround
      })
      return yield* buildPage(
        decodeRows,
        query.sessionId,
        rows,
        ({ first, last }) =>
          Effect.all({
            before: sql<SequenceRow>`SELECT m.seq FROM session_messages AS m
              WHERE m.session_id = ${query.sessionId} AND m.seq < ${first} AND ${conversationPredicate} LIMIT 1`.pipe(
              Effect.map((r) => r.length > 0)
            ),
            after: sql<SequenceRow>`SELECT m.seq FROM session_messages AS m
              WHERE m.session_id = ${query.sessionId} AND m.seq > ${last} AND ${conversationPredicate} LIMIT 1`.pipe(
              Effect.map((r) => r.length > 0)
            )
          }),
        "Conversation page is corrupt"
      )
    }).pipe(
      Effect.mapError(
        preserveTranscriptError("page", input.sessionId, "Could not read conversation page")
      )
    )

  const turnWorkPage = (input: TranscriptTurnWorkPageQuery) =>
    Effect.gen(function* () {
      const query = yield* Schema.decodeUnknownEffect(TranscriptTurnWorkPageQuerySchema)(
        input
      ).pipe(
        Effect.mapError((cause) =>
          queryError("page", input.sessionId, "Invalid turn-work page query", cause)
        )
      )
      const fromWhere = turnWorkFromWhere(query.sessionId, query.turnId)
      let rows: ReadonlyArray<TranscriptRow>
      if (TranscriptTurnWorkPageQuerySchema.guards.Latest(query)) {
        rows = Array.from(
          yield* sql<TranscriptRow>`SELECT ${selectCols} ${fromWhere} ORDER BY m.seq DESC LIMIT ${query.limit}`
        ).reverse()
      } else if (TranscriptTurnWorkPageQuerySchema.guards.After(query)) {
        rows =
          yield* sql<TranscriptRow>`SELECT ${selectCols} ${fromWhere} AND m.seq > ${query.sequence} ORDER BY m.seq ASC LIMIT ${query.limit}`
      } else {
        rows = Array.from(
          yield* sql<TranscriptRow>`SELECT ${selectCols} ${fromWhere} AND m.seq < ${query.sequence} ORDER BY m.seq DESC LIMIT ${query.limit}`
        ).reverse()
      }
      return yield* buildPage(
        decodeRows,
        query.sessionId,
        rows,
        ({ first, last }) =>
          Effect.all({
            before: sql<SequenceRow>`SELECT m.seq ${fromWhere} AND m.seq < ${first} LIMIT 1`.pipe(
              Effect.map((r) => r.length > 0)
            ),
            after: sql<SequenceRow>`SELECT m.seq ${fromWhere} AND m.seq > ${last} LIMIT 1`.pipe(
              Effect.map((r) => r.length > 0)
            )
          }),
        "Turn-work page is corrupt"
      )
    }).pipe(
      Effect.mapError(
        preserveTranscriptError("page", input.sessionId, "Could not read turn-work page")
      )
    )

  const turnIdsCarrying = (carrier: typeof workCarrierPredicate, label: string) =>
    Effect.fn(label)(function* (sessionId: string, turnIds: ReadonlyArray<string>) {
      if (turnIds.length === 0) return new Set<string>()
      const rows = yield* sql<{ readonly turn_id: string }>`
        SELECT DISTINCT t.turn_id FROM session_turns AS t
        WHERE t.session_id = ${sessionId} AND t.turn_id IN ${sql.in(turnIds)}
          AND EXISTS (
            SELECT 1 FROM session_messages AS m
            WHERE m.session_id = t.session_id
              AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
              AND ${messageTurnIdSql(sql, "m")} = t.turn_id AND ${carrier}
          )`.pipe(
        Effect.mapError((cause) =>
          queryError("page", sessionId, "Could not inspect turn work", cause)
        )
      )
      return new Set(rows.map((row) => row.turn_id))
    })

  return TranscriptQueries.of({
    turnInputs: Effect.fn("SqliteTranscriptQueries.turnInputs")(function* ({ sessionId, turnId }) {
      const rows = yield* sql<TranscriptRow>`
        SELECT ${selectCols} FROM session_messages AS m
        WHERE m.session_id = ${sessionId} AND ${messageTurnIdSql(sql, "m")} = ${turnId}
          AND m.role IN (${ROLE.user}, ${ROLE.interaction})
          AND json_extract(m.message_json, '$.superseded') IS NULL
          AND (m.message_id = ${turnId} OR json_extract(m.message_json, '$.applied_at') IS NOT NULL)
        ORDER BY m.seq ASC`.pipe(
        Effect.mapError((cause) =>
          queryError("page", sessionId, "Could not read accepted turn inputs", cause)
        )
      )
      return (yield* decodeRows(sessionId, rows)).map((record) => record.envelope)
    }),
    ownerMessagesAfter: makeOwnerMessagesAfter(sql, decodeRow),
    ownerWordsIn: makeOwnerWordsIn(sql),
    resolveReference: Effect.fn("SqliteTranscriptQueries.resolveReference")(
      function* (sessionId, messageOrClientId) {
        const rows = yield* sql<SequenceRow>`
        SELECT seq FROM (
          SELECT seq, 0 AS priority FROM session_messages
          WHERE session_id = ${sessionId}
            AND (message_id = ${messageOrClientId} OR client_id = ${messageOrClientId})
          UNION ALL
          SELECT message_start_seq AS seq, 1 AS priority FROM session_turns
          WHERE session_id = ${sessionId} AND turn_id = ${messageOrClientId}
        ) ORDER BY priority, seq DESC LIMIT 1`.pipe(
          Effect.mapError((cause) =>
            queryError("resolve", sessionId, "Could not resolve message reference", cause)
          )
        )
        return rows[0]?.seq ?? null
      }
    ),
    page,
    resolveConversationReference: Effect.fn("SqliteTranscriptQueries.resolveConversationReference")(
      function* (sessionId, messageOrClientId) {
        const rows = yield* sql<SequenceRow>`
        SELECT m.seq FROM session_messages AS m
        WHERE m.session_id = ${sessionId}
          AND (m.message_id = ${messageOrClientId} OR m.client_id = ${messageOrClientId})
          AND ${conversationPredicate}
        ORDER BY m.seq DESC LIMIT 1`.pipe(
          Effect.mapError((cause) =>
            queryError("resolve", sessionId, "Could not resolve conversation cursor", cause)
          )
        )
        return rows[0]?.seq ?? null
      }
    ),
    conversationPage,
    resolveTurnWorkReference: Effect.fn("SqliteTranscriptQueries.resolveTurnWorkReference")(
      function* (sessionId, turnId, messageId) {
        const rows = yield* sql<SequenceRow>`
          SELECT m.seq ${turnWorkFromWhere(sessionId, turnId)} AND m.message_id = ${messageId} LIMIT 1`.pipe(
          Effect.mapError((cause) =>
            queryError("resolve", sessionId, "Could not resolve turn-work cursor", cause)
          )
        )
        return rows[0]?.seq ?? null
      }
    ),
    toolCallCarrier: Effect.fn("SqliteTranscriptQueries.toolCallCarrier")(
      function* (sessionId, turnId, toolCallId) {
        const needle = `"id":${JSON.stringify(toolCallId)}`
        const [row] = yield* sql<TranscriptRow>`
        SELECT ${selectCols}
        FROM session_turns AS t
        JOIN session_messages AS m
          ON m.session_id = t.session_id AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
        WHERE t.session_id = ${sessionId} AND t.turn_id = ${turnId}
          AND m.role = ${ROLE.assistant} AND ${messageTurnIdSql(sql, "m")} = ${turnId}
          AND instr(json_extract(m.message_json, '$.tool_calls'), ${needle}) > 0
        ORDER BY m.seq ASC LIMIT 1`.pipe(
          Effect.mapError((cause) =>
            queryError("resolve", sessionId, "Could not find the tool call's carrier", cause)
          )
        )
        if (row === undefined) return null
        return yield* decodeRow(row).pipe(
          Effect.mapError((cause) =>
            cause instanceof TranscriptDataCorruptionError
              ? cause
              : queryError("resolve", sessionId, "Could not decode the tool call's carrier", cause)
          )
        )
      }
    ),
    turnWorkPage,
    toolResultsFor: Effect.fn("SqliteTranscriptQueries.toolResultsFor")(function* (
      sessionId,
      turnIds,
      toolCallIds,
      view: TranscriptResultView = TRANSCRIPT_RESULT_VIEW.full
    ) {
      if (turnIds.length === 0 || toolCallIds.length === 0) return []
      const content = sql`json_extract(m.message_json, '$.content')`
      const messageJson =
        view === TRANSCRIPT_RESULT_VIEW.compact
          ? sql`CASE WHEN json_type(m.message_json, '$.content') = 'text' AND length(${content}) > ${TRANSCRIPT_RESULT_PREVIEW_CHARS}
              THEN json_set(m.message_json, '$.content', substr(${content}, 1, ${TRANSCRIPT_RESULT_PREVIEW_CHARS}) || '…', '$.compact', json('true'))
              ELSE m.message_json END`
          : sql`m.message_json`
      const rows = yield* sql<TranscriptRow>`
        SELECT m.session_id, m.message_id, m.seq, m.role, ${messageJson} AS message_json,
               m.client_id, m.created_at
        FROM session_turns AS t
        JOIN session_messages AS m
          ON m.session_id = t.session_id AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
        WHERE t.session_id = ${sessionId} AND t.turn_id IN ${sql.in(turnIds)}
          AND ${messageTurnIdSql(sql, "m")} = t.turn_id
          AND ((m.role = ${ROLE.tool} AND json_extract(m.message_json, '$.async_tool_launch') IS NULL
                AND json_extract(m.message_json, '$.tool_call_id') IN ${sql.in(toolCallIds)}))
        ORDER BY m.seq ASC`.pipe(
        Effect.mapError((cause) =>
          queryError("page", sessionId, "Could not hydrate turn-work results", cause)
        )
      )
      return yield* Effect.forEach(rows, decodeRow)
    }),
    toolResultInSession: makeToolResultInSession(sql, decodeRow),
    turnIdsWithWork: turnIdsCarrying(
      workCarrierPredicate,
      "SqliteTranscriptQueries.turnIdsWithWork"
    ),
    turnIdsWithToolWork: turnIdsCarrying(
      toolWorkCarrierPredicate,
      "SqliteTranscriptQueries.turnIdsWithToolWork"
    ),
    toolCallCounts: makeToolCallCounts(
      sql,
      conversationCallPredicate(sql),
      hiddenChatToolPredicate(sql)
    ),
    originsForTurns: Effect.fn("SqliteTranscriptQueries.originsForTurns")(
      function* (sessionId, turnIds) {
        if (turnIds.length === 0) return new Map()
        const rows = yield* sql<{ readonly turn_id: string; readonly origin_json: string }>`
        SELECT json_extract(metadata_json, '$.turn_id') AS turn_id,
               json_extract(metadata_json, '$.run_context.origin') AS origin_json
        FROM chat_runs
        WHERE session_id = ${sessionId}
          AND json_extract(metadata_json, '$.turn_id') IN ${sql.in(turnIds)}
        ORDER BY started_at, run_id`.pipe(
          Effect.mapError((cause) =>
            queryError("page", sessionId, "Could not read transcript turn origins", cause)
          )
        )
        const origins = new Map<string, typeof RunOriginSchema.Type>()
        for (const row of rows) {
          const origin = yield* decodeJson(RunOriginSchema, row.origin_json).pipe(
            Effect.mapError((cause) =>
              corruption(sessionId, "Transcript turn origin is corrupt", cause)
            )
          )
          const existing = origins.get(row.turn_id)
          if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(origin))
            return yield* corruption(sessionId, "Transcript turn has conflicting durable origins")
          origins.set(row.turn_id, origin)
        }
        return origins
      }
    ),
    ...makeTranscriptSearches(sql, writer.sql, conversationMessagePredicate)
  })
}
