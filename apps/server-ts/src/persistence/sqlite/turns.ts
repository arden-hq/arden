import type { Fragment, Statement } from "effect/unstable/sql/Statement"
import type { Row } from "effect/unstable/sql/SqlConnection"
import { CHAT_MESSAGE_MAX_LENGTH, type ChatReplyContext } from "@arden-hq/protocol/chat"
import { Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { cutText } from "@arden-hq/std/text"
import { parseJsonText } from "@arden-hq/protocol/common"
import {
  type Statement as PersonWrittenSqlStatement,
  SqlClient,
  type Statement as TranscriptOwnerMessagesStatement
} from "effect/unstable/sql"

import type { Backfill } from "./backfills/backfill.js"
import type { PersistenceDeps } from "./deps.js"
import { SessionTurnQueries, SessionTurnQueryError } from "../turns/queries.js"
import { agentResultMessagePredicate } from "./agent-result-presentation.js"
import { disposableForkSql } from "../schema/fork-disposition.js"
import { failedRunStatusList, restartCutRunSql } from "./status-sets.js"
import { inArdenWords } from "../restart-notice.js"
import { type TranscriptMessageRecord, TranscriptPageQuerySchema } from "../transcript/model.js"
import {
  type TranscriptQueries,
  TranscriptQueryError,
  type TranscriptQueryFailure
} from "../transcript/queries.js"
import { userContent } from "../transcript/user-content.js"

export const writtenByPersonSql = (
  sql: SqlClient.SqlClient,
  messageJson: PersonWrittenSqlStatement.Fragment
): PersonWrittenSqlStatement.Fragment =>
  sql`(json_extract(${messageJson}, '$.role') = ${ROLE.user}
    AND json_type(${messageJson}, '$.question_answer') IS NULL)`

export const chatActivitySql = (
  sql: SqlClient.SqlClient,
  messageJson: PersonWrittenSqlStatement.Fragment
): PersonWrittenSqlStatement.Fragment =>
  sql`(${writtenByPersonSql(sql, messageJson)}
    OR (json_extract(${messageJson}, '$.role') = ${ROLE.interaction}
      AND json_extract(${messageJson}, '$.from.source') = 'automation')
    OR json_extract(${messageJson}, '$.role') = ${ROLE.assistant})`

export interface TranscriptRow {
  readonly session_id: string
  readonly message_id: string
  readonly seq: number
  readonly role: string
  readonly message_json: string
  readonly client_id: string | null
  readonly created_at: string
}

export const makeToolResultInSession = (
  sql: SqlClient.SqlClient,
  decodeRow: (row: TranscriptRow) => Effect.Effect<TranscriptMessageRecord, TranscriptQueryFailure>
): TranscriptQueries["Service"]["toolResultInSession"] =>
  Effect.fn("SqliteTranscriptQueries.toolResultInSession")(function* (
    sessionId: string,
    toolCallId: string
  ) {
    const needle = JSON.stringify(toolCallId)
    const rows = yield* sql<TranscriptRow>`
        SELECT session_id, message_id, seq, role, message_json, client_id, created_at
        FROM session_messages
        WHERE session_id = ${sessionId}
          AND ((role = ${ROLE.tool} AND instr(message_json, ${needle}) > 0
                AND json_extract(message_json, '$.tool_call_id') = ${toolCallId}
                AND json_extract(message_json, '$.async_tool_launch') IS NULL))
        ORDER BY seq DESC
        LIMIT 1
      `.pipe(
      Effect.mapError(
        (cause) =>
          new TranscriptQueryError({
            operation: "resolve",
            sessionId,
            message: "Could not find the tool call's result",
            cause
          })
      )
    )
    const row = rows[0]
    return row === undefined ? null : yield* decodeRow(row)
  })

export const ownerWordsSql = (
  sql: SqlClient.SqlClient,
  m: TranscriptOwnerMessagesStatement.Fragment
): TranscriptOwnerMessagesStatement.Fragment => sql`${m}.author IN ('owner', 'answer')`

const failure = (sessionId: string, message: string) => (cause: unknown) =>
  new TranscriptQueryError({ operation: "page", sessionId, message, cause })

export const makeOwnerWordsIn =
  (sql: SqlClient.SqlClient): TranscriptQueries["Service"]["ownerWordsIn"] =>
  (sessionId, messageIds) =>
    messageIds.length === 0
      ? Effect.succeed(new Set())
      : sql<{ readonly message_id: string }>`
      SELECT message.message_id FROM session_messages AS message
      WHERE message.session_id = ${sessionId} AND message.message_id IN ${sql.in(messageIds)}
        AND ${ownerWordsSql(sql, sql`message`)}
    `.pipe(
          Effect.map((rows) => new Set(rows.map((row) => row.message_id))),
          Effect.mapError(failure(sessionId, "Could not read the owner's words"))
        )

export const makeOwnerMessagesAfter = (
  sql: SqlClient.SqlClient,
  decodeRow: (row: TranscriptRow) => Effect.Effect<TranscriptMessageRecord, TranscriptQueryFailure>
): TranscriptQueries["Service"]["ownerMessagesAfter"] =>
  Effect.fn("SqliteTranscriptQueries.ownerMessagesAfter")(function* (input) {
    const query = yield* Schema.decodeUnknownEffect(TranscriptPageQuerySchema)({
      _tag: "After",
      ...input
    }).pipe(Effect.mapError(failure(input.sessionId, "Invalid owner-message query")))
    const rows = yield* sql<TranscriptRow>`
      SELECT session_id, message_id, seq, role, message_json, client_id, created_at
      FROM session_messages AS message
      WHERE session_id = ${query.sessionId} AND seq > ${input.sequence}
        AND ${ownerWordsSql(sql, sql`message`)}
      ORDER BY seq ASC LIMIT ${query.limit}
    `.pipe(Effect.mapError(failure(input.sessionId, "Could not read owner messages")))
    return yield* Effect.forEach(rows, decodeRow)
  })

export const conversationCallPredicate = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`
    (
      COALESCE(json_extract(call.value, '$.presentation'), '') = 'conversation'
    )
  `

export const communicationToldSql = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`(json_extract(m.message_json, '$.communication') IS NOT NULL
    AND json_extract(m.message_json, '$.communication.arrival.event') IS NOT 'needs_you')`

export const ownMessagePredicate = (sql: SqlClient.SqlClient): Statement<Row> => sql`
  json_type(m.message_json, '$.forked_from') IS NOT 'text'
  AND NOT EXISTS (
    SELECT 1 FROM session_fork_requests AS fork
    JOIN sessions AS child ON child.session_id = fork.child_session_id
    JOIN session_messages AS boundary ON boundary.session_id = child.session_id
      AND boundary.message_id = json_extract(child.metadata, '$.fork_origin.sourceMessageId')
    WHERE fork.child_session_id = m.session_id
      AND ${sql.literal(disposableForkSql("fork"))}
      AND m.seq <= boundary.seq
  )`

export const conversationMessagePredicate = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`
    ${ownMessagePredicate(sql)} AND
    (
      m.role = ${ROLE.user}
      OR
      (
        m.role = ${ROLE.interaction}
        AND (
          json_extract(m.message_json, '$.from.source') IN ('automation', 'agent', 'workflow')
          OR ${agentResultMessagePredicate(sql)}
          OR ${communicationDrawnSql(sql)}
        )
      )
      OR
      (
        m.role = ${ROLE.assistant}
        AND m.search_text IS NOT NULL
        AND json_extract(m.message_json, '$.compaction') IS NULL
      )
      OR
      (
        -- A call whose result is conversation content (a card, a proposal, a
        -- navigation request) keeps its carrier in the conversation stream
        -- even when it says nothing else.
        m.role = ${ROLE.assistant}
        AND json_extract(m.message_json, '$.compaction') IS NULL
        AND EXISTS (
          SELECT 1
          FROM json_each(m.message_json, '$.tool_calls') AS call
          WHERE ${conversationCallPredicate(sql)}
        )
      )
    )
  `

export const toolWorkCarrierMessagePredicate = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`
    ${ownMessagePredicate(sql)} AND
    (
      m.role = ${ROLE.assistant}
      AND (
        COALESCE(json_array_length(m.message_json, '$.provider_tool_calls'), 0) > 0
        OR EXISTS (
          SELECT 1
          FROM json_each(m.message_json, '$.tool_calls') AS call
          WHERE NOT ${conversationCallPredicate(sql)}
        )
      )
    )
  `

export const workCarrierMessagePredicate = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`
    ${ownMessagePredicate(sql)} AND
    (
      m.role = ${ROLE.assistant}
      AND json_extract(m.message_json, '$.superseded') IS NULL
      AND (
        length(trim(COALESCE(json_extract(m.message_json, '$.reasoning_content'), ''))) > 0
        OR COALESCE(json_array_length(m.message_json, '$.provider_tool_calls'), 0) > 0
        OR EXISTS (
          SELECT 1
          FROM json_each(m.message_json, '$.tool_calls') AS call
          WHERE NOT ${conversationCallPredicate(sql)}
        )
        OR EXISTS (
          SELECT 1
          FROM json_each(m.message_json, '$.output_parts') AS part
          WHERE json_extract(part.value, '$.type') = 'reasoning'
        )
      )
    )
  `

const communicationDrawnSql = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`(${communicationToldSql(sql)}
    AND COALESCE(json_extract(m.message_json, '$.communication.shown'), 1) <> 0)`

interface TurnShellRow {
  readonly turn_id: string
  readonly message_start_seq: number
  readonly message_end_seq: number
  readonly started_at: string
  readonly ended_at: string
  readonly error_code: string | null
  readonly error_message: string | null
}

export const makeSessionTurnQueries = ({
  reader
}: Pick<PersistenceDeps, "reader">): SessionTurnQueries["Service"] => {
  const sql = reader
  const shellsFor = Effect.fn("SessionTurnQueries.shellsFor")(function* (
    sessionId: string,
    turnIds: ReadonlyArray<string>
  ) {
    if (turnIds.length === 0) return []
    const rows = yield* sql<TurnShellRow>`
      WITH last_run AS (
        SELECT json_extract(metadata_json, '$.turn_id') AS turn_id,
               status, stop_reason, error_code, error_message,
               ROW_NUMBER() OVER (
                 PARTITION BY json_extract(metadata_json, '$.turn_id')
                 ORDER BY started_at DESC, run_id DESC
               ) AS recency
        FROM chat_runs
        WHERE session_id = ${sessionId}
          AND json_extract(metadata_json, '$.turn_id') IN ${sql.in(turnIds)}
      )
      SELECT turn.turn_id, turn.message_start_seq, turn.message_end_seq,
             turn.started_at, turn.ended_at,
             last_run.error_code, last_run.error_message
      FROM session_turns AS turn
      LEFT JOIN last_run
        ON last_run.turn_id = turn.turn_id
       AND last_run.recency = 1
       AND last_run.status IN ${failedRunStatusList}
       AND NOT ${restartCutRunSql("last_run")}
       AND last_run.error_code IS NOT NULL
       AND last_run.error_message IS NOT NULL
      WHERE turn.session_id = ${sessionId} AND turn.turn_id IN ${sql.in(turnIds)}
      ORDER BY turn.turn_index
    `.pipe(
      Effect.mapError(
        (cause) =>
          new SessionTurnQueryError({
            sessionId,
            message: "Could not load session turn shells",
            cause
          })
      )
    )
    return rows.map((row) => ({
      turnId: row.turn_id,
      messageStartSeq: row.message_start_seq,
      messageEndSeq: row.message_end_seq,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      failure:
        row.error_code === null || row.error_message === null
          ? undefined
          : { code: row.error_code, message: inArdenWords(row.error_message) }
    }))
  })

  return SessionTurnQueries.of({ shellsFor })
}

const SQLITE_JSON_ARRAY_TYPE = "array"

export const messageQuote = Effect.fn("MessageQuote.read")(function* (
  sql: SqlClient.SqlClient,
  where: { readonly sessionId: string; readonly messageId: string }
) {
  const rows = yield* sql<{
    readonly role: string
    readonly content: string | null
    readonly content_type: string | null
  }>`SELECT role, json_extract(message_json, '$.content') AS content,
      json_type(message_json, '$.content') AS content_type
    FROM session_messages
    WHERE session_id = ${where.sessionId} AND message_id = ${where.messageId}`
  const row = rows[0]
  if (row === undefined || row.content === null) return undefined
  if (row.role !== ROLE.user && row.role !== ROLE.assistant) return undefined
  const content: unknown =
    row.content_type === SQLITE_JSON_ARRAY_TYPE ? parseJsonText(row.content) : row.content
  const text = userContent(content).text
  if (text === "") return undefined
  return {
    messageId: where.messageId,
    role: row.role,
    content: cutText(text, CHAT_MESSAGE_MAX_LENGTH)
  } satisfies ChatReplyContext
})

const MESSAGE_TURN_IDS_BACKFILL = "message_turn_ids"

export const messageTurnIdSql = (sql: SqlClient.SqlClient, table: string): Fragment =>
  sql.literal(`(CASE
    WHEN EXISTS (SELECT 1 FROM message_turns AS mt WHERE mt.message_rowid = ${table}.message_rowid)
    THEN (SELECT mt.turn_id FROM message_turns AS mt WHERE mt.message_rowid = ${table}.message_rowid)
    ELSE json_extract(${table}.message_json, '$.turn_id')
  END)`)

export const messageTurnIdsBackfill: Backfill = {
  name: MESSAGE_TURN_IDS_BACKFILL,
  landed: "2026-11-09",
  chunk: Effect.fn("MessageTurns.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly message_rowid: number }>`
      SELECT message_rowid FROM session_messages
      WHERE message_rowid > ${Number(cursor ?? 0)}
      ORDER BY message_rowid LIMIT ${limit}
    `
    const first = rows[0]
    const last = rows.at(-1)
    if (first === undefined || last === undefined) return { converted: 0, next: undefined }
    yield* sql`
      INSERT OR IGNORE INTO message_turns (message_rowid, turn_id)
      SELECT message_rowid,
        CASE WHEN json_valid(message_json) THEN json_extract(message_json, '$.turn_id') END
      FROM session_messages
      WHERE message_rowid BETWEEN ${first.message_rowid} AND ${last.message_rowid}
    `
    return {
      converted: rows.length,
      next: rows.length < limit ? undefined : String(last.message_rowid)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly n: number }>`
      SELECT CASE
        WHEN state.finished_at IS NOT NULL THEN 0
        ELSE max(0, COALESCE((SELECT max(message_rowid) FROM session_messages), 0)
          - COALESCE(CAST(state.cursor AS INTEGER), 0))
      END AS n
      FROM (SELECT 1) LEFT JOIN data_backfills AS state
        ON state.name = ${MESSAGE_TURN_IDS_BACKFILL}
    `
    return rows[0]?.n ?? 0
  })
}

export const currentSessionTurnId = Effect.fn("Sqlite.currentSessionTurnId")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<{ readonly turn_id: string | null }>`
    SELECT ${messageTurnIdSql(sql, "session_messages")} AS turn_id
    FROM session_messages
    WHERE session_id = ${sessionId}
    ORDER BY seq DESC
    LIMIT 1
  `
  return rows[0]?.turn_id ?? null
})

export const appendSessionTurn = Effect.fn("Sqlite.appendSessionTurn")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly turnId: string
    readonly firstSequence: number
    readonly messages: ReadonlyArray<{ readonly message_id: string; readonly created_at: string }>
  }
) {
  const first = input.messages[0]
  const last = input.messages.at(-1)
  if (first === undefined || last === undefined) return
  let startedAt = first.created_at
  let endedAt = first.created_at
  for (const message of input.messages) {
    if (message.created_at < startedAt) startedAt = message.created_at
    if (message.created_at > endedAt) endedAt = message.created_at
  }
  const lastSequence = input.firstSequence + input.messages.length - 1
  yield* sql`
    INSERT INTO session_turns (
      session_id, turn_id, turn_index, user_message_id,
      message_start_id, message_end_id, message_start_seq, message_end_seq,
      started_at, ended_at
    ) VALUES (
      ${input.sessionId}, ${input.turnId},
      (SELECT COALESCE(MAX(turn_index) + 1, 0) FROM session_turns WHERE session_id = ${input.sessionId}),
      ${input.turnId}, ${first.message_id}, ${last.message_id},
      ${input.firstSequence}, ${lastSequence}, ${startedAt}, ${endedAt}
    )
    ON CONFLICT(session_id, turn_id) DO UPDATE SET
      message_end_id = excluded.message_end_id,
      message_end_seq = excluded.message_end_seq,
      started_at = MIN(session_turns.started_at, excluded.started_at),
      ended_at = MAX(session_turns.ended_at, excluded.ended_at)
  `
})

export const rebuildSessionTurns = Effect.fn("Sqlite.rebuildSessionTurns")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  { fromSeq = 0 }: { readonly fromSeq?: number } = {}
) {
  const affected = yield* sql<{ readonly start_seq: number | null }>`
    SELECT MIN(message_start_seq) AS start_seq FROM session_turns
    WHERE session_id = ${sessionId} AND message_end_seq >= ${fromSeq}
  `
  const scanFrom = Math.min(fromSeq, affected[0]?.start_seq ?? fromSeq)
  yield* sql`DELETE FROM session_turns WHERE session_id = ${sessionId} AND message_end_seq >= ${fromSeq}`
  yield* sql`
    WITH turns AS (
      SELECT ${messageTurnIdSql(sql, "session_messages")} AS turn_id,
             MIN(seq) AS start_seq,
             MAX(seq) AS end_seq,
             MIN(created_at) AS started_at,
             MAX(created_at) AS ended_at,
             ROW_NUMBER() OVER (ORDER BY MIN(seq)) - 1 AS turn_rank
      FROM session_messages
      WHERE session_id = ${sessionId}
        AND seq >= ${scanFrom}
        AND ${messageTurnIdSql(sql, "session_messages")} IS NOT NULL
        AND ${messageTurnIdSql(sql, "session_messages")} NOT IN (
          SELECT turn_id FROM session_turns WHERE session_id = ${sessionId}
        )
      GROUP BY ${messageTurnIdSql(sql, "session_messages")}
    ),
    base AS (
      SELECT COALESCE(MAX(turn_index) + 1, 0) AS next_index
      FROM session_turns WHERE session_id = ${sessionId}
    )
    INSERT INTO session_turns (
      session_id, turn_id, turn_index, user_message_id,
      message_start_id, message_end_id, message_start_seq, message_end_seq,
      started_at, ended_at
    )
    SELECT ${sessionId}, turns.turn_id, base.next_index + turns.turn_rank, turns.turn_id,
           starting.message_id, ending.message_id, turns.start_seq, turns.end_seq,
           turns.started_at, turns.ended_at
    FROM turns
    CROSS JOIN base
    JOIN session_messages AS starting
      ON starting.session_id = ${sessionId} AND starting.seq = turns.start_seq
    JOIN session_messages AS ending
      ON ending.session_id = ${sessionId} AND ending.seq = turns.end_seq
    ORDER BY turns.turn_rank
  `
})
