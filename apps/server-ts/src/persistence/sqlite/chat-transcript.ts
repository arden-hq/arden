import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type { Row } from "effect/unstable/sql/SqlConnection"
import { Effect, Predicate, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { STREAM_RECORD } from "@arden-hq/protocol/chat"
import { SqlClient, type SqlError, type Statement } from "effect/unstable/sql"

import type { Backfill } from "./backfills/backfill.js"
import { appendSessionTurn } from "./turns.js"
import { decodeJson, encodeJson } from "./json.js"
import {
  messageAuthor,
  MessageRoleSchema,
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  visibleMessageCount,
  withoutTurnStamp
} from "../transcript/model.js"
import { sessionAncestors } from "./tree-walk.js"
import { transcriptSearchText } from "../transcript/search-text.js"
import {
  ActiveContextError,
  type ChatWriteOperation,
  loadActiveContext,
  loadActiveIds,
  loadActiveTail,
  loadLastActiveMessage,
  turnTouchesRecencySql,
  writeError
} from "./session-rows.js"
import {
  type ChatCheckpointAnchor,
  type ChatWriteError,
  REQUEST_HASH_VERSION
} from "../chat/store.js"
import { uploadIdsIn } from "../sessions/chat-uploads.js"

export const assistantTextStart = (messageId: string): ChatProjectionEvent => ({
  type: "TEXT_MESSAGE_START",
  message_id: messageId,
  record: { kind: STREAM_RECORD.part, record_id: messageId },
  role: ROLE.assistant
})

interface SessionRow {
  readonly space_id: string | null
  readonly session_id: string
  readonly active_message_count: number
  readonly metadata: string | null
  readonly chat_model: string | null
  readonly session_type: string
}

export interface LiveSessionRow extends SessionRow {
  readonly origin_automation_id: string | null
}

export const loadLiveSession = Effect.fn("SqliteChatWriteStore.loadLiveSession")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<LiveSessionRow>`
    SELECT session_id, active_message_count, metadata, chat_model, session_type, space_id,
      origin_automation_id
    FROM sessions
    WHERE session_id = ${sessionId} AND archived_at IS NULL
    LIMIT 1
  `.pipe(
    Effect.mapError((cause) =>
      writeError("start", "storage", "Could not load live session", {
        sessionId,
        cause
      })
    )
  )
  const row = rows[0]
  return row === undefined
    ? yield* writeError("start", "not_found", "Live session was not found", { sessionId })
    : row
})

export const loadSession = Effect.fn("SqliteChatWriteStore.loadSession")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  operation: ChatWriteOperation
) {
  const rows = yield* sql<SessionRow>`
    SELECT session_id, active_message_count, metadata, chat_model, session_type, space_id
    FROM sessions
    WHERE session_id = ${sessionId}
    LIMIT 1
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not load session", {
        sessionId,
        cause
      })
    )
  )
  const row = rows[0]
  return row === undefined
    ? yield* writeError(operation, "not_found", "Session was not found", { sessionId })
    : row
})

export const schedulingForSession = Effect.fn("SqliteChatWriteStore.schedulingForSession")(
  function* (
    sql: SqlClient.SqlClient,
    sessionId: string,
    sessionType: string,
    maxConcurrentAgents: number,
    operation: ChatWriteOperation
  ) {
    if (sessionType !== SESSION_TYPE.agent) return { kind: "unrestricted" as const }
    return {
      kind: "agent_tree" as const,
      treeRootSessionId: yield* sessionTreeRoot(sql, sessionId, operation),
      maxConcurrentAgents
    }
  }
)

export const sessionTreeRoot = Effect.fn("SqliteChatWriteStore.sessionTreeRoot")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  operation: ChatWriteOperation
) {
  const rows = yield* sql<{ readonly root_session_id: string }>`
    WITH RECURSIVE ${sessionAncestors(sql, {
      name: "lineage",
      from: sql`SELECT session_id FROM sessions WHERE session_id = ${sessionId}`,
      depth: { max: 64 }
    })}
    SELECT session_id AS root_session_id
    FROM lineage
    ORDER BY depth DESC
    LIMIT 1
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not resolve the Session tree", {
        sessionId,
        cause
      })
    )
  )
  const root = rows[0]
  return root === undefined
    ? yield* writeError(operation, "corrupt", "Session lineage is invalid", { sessionId })
    : root.root_session_id
})

export const CHAT_UPLOAD_MESSAGES_BACKFILL = "chat_upload_messages"

export const chatUploadMessagesBackfill: Backfill = {
  name: CHAT_UPLOAD_MESSAGES_BACKFILL,
  landed: "2026-11-09",
  chunk: Effect.fn("ChatUploadMessages.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly message_rowid: number; readonly names: number }>`
      SELECT message_rowid,
        (role IN (${ROLE.user}, ${ROLE.interaction}) AND instr(message_json, '/uploads/') > 0) AS names
      FROM session_messages
      WHERE message_rowid > ${Number(cursor ?? 0)}
      ORDER BY message_rowid LIMIT ${limit}
    `
    let converted = 0
    for (const row of rows) {
      if (row.names !== 1) continue
      yield* sql`INSERT OR IGNORE INTO chat_upload_unlisted (message_rowid)
        VALUES (${row.message_rowid})`
      converted += 1
    }
    const last = rows.at(-1)
    return {
      converted,
      next: rows.length < limit || last === undefined ? undefined : String(last.message_rowid)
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
        ON state.name = ${CHAT_UPLOAD_MESSAGES_BACKFILL}
    `
    return rows[0]?.n ?? 0
  })
}

const UNLISTED_CHUNK = 64

export const listUploadRefsChunk = Effect.fn("ChatUploadRefs.listChunk")(function* (
  sql: SqlClient.SqlClient
) {
  const noted = yield* sql<{ readonly message_rowid: number }>`
    SELECT message_rowid FROM chat_upload_unlisted ORDER BY message_rowid LIMIT ${UNLISTED_CHUNK}`
  if (noted.length === 0) return false
  const ids = noted.map((row) => row.message_rowid)
  const messages = yield* sql<{
    readonly message_rowid: number
    readonly role: string
    readonly message_json: string
  }>`SELECT message_rowid, role, message_json FROM session_messages
    WHERE message_rowid IN ${sql.in(ids)}`
  yield* sql`DELETE FROM chat_upload_refs WHERE message_rowid IN ${sql.in(ids)}`
  for (const message of messages) {
    if (message.role !== ROLE.user && message.role !== ROLE.interaction) continue
    for (const uploadId of uploadIdsIn(message.message_json)) {
      yield* sql`INSERT OR IGNORE INTO chat_upload_refs (upload_id, message_rowid)
        VALUES (${uploadId}, ${message.message_rowid})`
    }
  }
  yield* sql`DELETE FROM chat_upload_unlisted WHERE message_rowid IN ${sql.in(ids)}`
  return noted.length === UNLISTED_CHUNK
})

export const keyMessageJson = (sql: SqlClient.SqlClient, alias: string): Statement.Fragment =>
  sql`COALESCE(${sql(alias)}.message_json, (
    SELECT transcript.message_json FROM session_messages AS transcript
    WHERE transcript.session_id = ${sql(alias)}.session_id
      AND transcript.message_id = ${sql(alias)}.message_id
  ))`

export const insertChatKey = (
  sql: SqlClient.SqlClient,
  key: {
    readonly sessionId: string
    readonly clientId: string
    readonly requestHash: string
    readonly runId: string | null
    readonly messageId: string
    readonly messageJson: string
    readonly status: "accepted" | "queued" | "running"
    readonly at: string
  }
): Statement.Statement<Row> => sql`
  INSERT INTO chat_idempotency_keys (
    session_id, client_id, request_hash, request_hash_version, run_id, message_id, message_json,
    status, created_at, updated_at
  ) VALUES (
    ${key.sessionId}, ${key.clientId}, ${key.requestHash}, ${REQUEST_HASH_VERSION}, ${key.runId},
    ${key.messageId},
    CASE WHEN EXISTS (
      SELECT 1 FROM session_messages
      WHERE session_id = ${key.sessionId} AND message_id = ${key.messageId}
    ) THEN NULL ELSE ${key.messageJson} END,
    ${key.status}, ${key.at}, ${key.at}
  )
`

export const releaseKeyMessageCopies = Effect.fn("SqlitePersistence.releaseKeyMessageCopies")(
  function* (
    sql: SqlClient.SqlClient,
    sessionId: string,
    messages: ReadonlyArray<{ readonly message_id: string; readonly client_id?: string }>
  ) {
    for (const message of messages) {
      if (message.client_id === undefined) continue
      yield* sql`
        UPDATE chat_idempotency_keys SET message_json = NULL
        WHERE session_id = ${sessionId} AND client_id = ${message.client_id}
          AND message_id = ${message.message_id} AND message_json IS NOT NULL
      `
    }
  }
)

export const restoreKeyMessageCopies = Effect.fn("SqlitePersistence.restoreKeyMessageCopies")(
  function* (sql: SqlClient.SqlClient, sessionId: string, messageIds?: ReadonlyArray<string>) {
    if (messageIds !== undefined && messageIds.length === 0) return
    const only =
      messageIds === undefined ? sql`` : sql`AND receipt.message_id IN ${sql.in([...messageIds])}`
    yield* sql`
      UPDATE chat_idempotency_keys AS receipt
      SET message_json = (
        SELECT transcript.message_json FROM session_messages AS transcript
        WHERE transcript.session_id = receipt.session_id AND transcript.message_id = receipt.message_id
      )
      WHERE receipt.session_id = ${sessionId} AND receipt.message_json IS NULL ${only}
    `
  }
)

export const MessageListSchema = Schema.Array(StoredMessageEnvelopeSchema)
const envelopeEquivalent = Schema.toEquivalence(StoredMessageEnvelopeSchema)
const messageEquivalent = (left: StoredMessageEnvelope, right: StoredMessageEnvelope): boolean =>
  envelopeEquivalent(withoutTurnStamp(left), withoutTurnStamp(right))

interface TranscriptEnvelopeRow {
  readonly seq: number
  readonly message_id: string
  readonly role: string
  readonly message_json: string
  readonly client_id: string | null
  readonly created_at: string
}

export const loadActiveMessages = (
  sql: SqlClient.SqlClient,
  sessionId: string,
  operation: ChatWriteOperation
): Effect.Effect<ReadonlyArray<StoredMessageEnvelope>, ChatWriteError> =>
  loadActiveContext(sql, sessionId).pipe(Effect.mapError(contextError(operation, sessionId)))

export const loadLastActiveMessageFor = (
  sql: SqlClient.SqlClient,
  sessionId: string,
  operation: ChatWriteOperation
): Effect.Effect<StoredMessageEnvelope | undefined, ChatWriteError> =>
  loadLastActiveMessage(sql, sessionId).pipe(Effect.mapError(contextError(operation, sessionId)))

export const contextError =
  (
    operation: ChatWriteOperation,
    sessionId: string
  ): ((cause: ActiveContextError | SqlError.SqlError) => ChatWriteError) =>
  (cause: ActiveContextError | SqlError.SqlError): ChatWriteError =>
    cause instanceof ActiveContextError
      ? writeError(operation, cause.reason, cause.message, { sessionId, cause })
      : writeError(operation, "storage", "Could not load the active context", {
          sessionId,
          cause
        })

export const historyTail = Effect.fn("SqliteChatWriteStore.historyTail")(function* (
  sql: SqlClient.SqlClient,
  ids: { readonly sessionId: string; readonly runId: string },
  messages: ReadonlyArray<StoredMessageEnvelope>,
  operation: ChatWriteOperation
) {
  const activeIds = yield* loadActiveIds(sql, ids.sessionId).pipe(
    Effect.mapError(contextError(operation, ids.sessionId))
  )
  const rewritten = () =>
    writeError(operation, "invalid", "Chat history cannot remove or rewrite active messages", ids)
  if (
    messages.length < activeIds.length ||
    activeIds.some((id, index) => messages[index]?.message_id !== id)
  ) {
    return yield* rewritten()
  }
  const newest = messages[activeIds.length - 1]
  if (newest !== undefined) {
    const stored = yield* loadLastActiveMessageFor(sql, ids.sessionId, operation)
    if (stored === undefined || !messageEquivalent(stored, newest)) return yield* rewritten()
  }
  return messages.slice(activeIds.length)
})

export const appendedHistoryTail = Effect.fn("SqliteChatWriteStore.appendedHistoryTail")(function* (
  sql: SqlClient.SqlClient,
  ids: { readonly sessionId: string; readonly runId: string },
  anchor: ChatCheckpointAnchor,
  messages: ReadonlyArray<StoredMessageEnvelope>
) {
  const rewritten = () =>
    writeError(
      "checkpoint",
      "invalid",
      "Chat history cannot remove or rewrite active messages",
      ids
    )
  const rows = yield* sql<{
    readonly context_generation: number
    readonly active_message_count: number
  }>`
      SELECT context_generation, active_message_count FROM sessions
      WHERE session_id = ${ids.sessionId}
    `.pipe(Effect.mapError(contextError("checkpoint", ids.sessionId)))
  const state = rows[0]
  if (
    state === undefined ||
    state.context_generation !== anchor.contextGeneration ||
    state.active_message_count < anchor.activeCount
  )
    return yield* rewritten()
  const alreadyStored = state.active_message_count - anchor.activeCount
  if (alreadyStored > messages.length) return yield* rewritten()
  const tail = yield* loadActiveTail(
    sql,
    ids.sessionId,
    alreadyStored + (anchor.activeCount > 0 ? 1 : 0)
  ).pipe(Effect.mapError(contextError("checkpoint", ids.sessionId)))
  const boundary = anchor.activeCount > 0 ? tail[0] : undefined
  if (
    (anchor.activeCount > 0 &&
      (anchor.lastMessage === null ||
        boundary === undefined ||
        !messageEquivalent(boundary, anchor.lastMessage))) ||
    (anchor.activeCount === 0 && anchor.lastMessage !== null)
  )
    return yield* rewritten()
  const stored = anchor.activeCount > 0 ? tail.slice(1) : tail
  if (
    stored.length !== alreadyStored ||
    stored.some((message, index) => {
      const next = messages[index]
      return next === undefined || !messageEquivalent(message, next)
    })
  )
    return yield* rewritten()
  return messages.slice(alreadyStored)
})

const rejectExistingMessageId = Effect.fn("SqliteChatWriteStore.rejectExistingMessageId")(
  function* (
    sql: SqlClient.SqlClient,
    sessionId: string,
    message: StoredMessageEnvelope,
    operation: ChatWriteOperation
  ) {
    const rows = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present
    FROM session_messages
    WHERE session_id = ${sessionId} AND message_id = ${message.message_id}
    LIMIT 1
  `.pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not inspect transcript message id", {
          sessionId,
          cause
        })
      )
    )
    if (rows.length > 0) {
      return yield* writeError(
        operation,
        "corrupt",
        "Message id already exists in the transcript",
        { sessionId }
      )
    }
  }
)

export const loadTranscriptEnvelopesById = Effect.fn(
  "SqliteChatWriteStore.loadTranscriptEnvelopesById"
)(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  messageIds: ReadonlyArray<string>,
  operation: ChatWriteOperation
) {
  if (messageIds.length === 0) return []
  const rows = yield* sql<TranscriptEnvelopeRow>`
    SELECT seq, message_id, role, message_json, client_id, created_at
    FROM session_messages
    WHERE session_id = ${sessionId}
      AND message_id IN ${sql.in(messageIds)}
    ORDER BY seq
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not load the active durable Chat transcript", {
        sessionId,
        cause
      })
    )
  )
  return yield* decodeTranscriptRows(rows, sessionId, operation)
})

export const rejectTranscriptIds = Effect.fn("SqliteChatWriteStore.rejectTranscriptIds")(function* (
  sql: SqlClient.SqlClient,
  run: { readonly session_id: string; readonly run_id: string },
  appended: ReadonlyArray<StoredMessageEnvelope>,
  operation: ChatWriteOperation
) {
  if (appended.length === 0) return
  const known = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM session_messages
      WHERE session_id = ${run.session_id}
        AND message_id IN ${sql.in(appended.map((message) => message.message_id))}
      LIMIT 1
    `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not inspect transcript message ids", {
        sessionId: run.session_id,
        runId: run.run_id,
        cause
      })
    )
  )
  if (known.length > 0) {
    return yield* writeError(
      operation,
      "invalid",
      "Chat history cannot reorder transcript messages",
      { sessionId: run.session_id, runId: run.run_id }
    )
  }
})

export const loadMintedMessageIds = Effect.fn("SqliteChatWriteStore.loadMintedMessageIds")(
  function* (
    sql: SqlClient.SqlClient,
    sessionId: string,
    turnId: string,
    operation: ChatWriteOperation
  ) {
    const rows = yield* sql<{ readonly message_id: string }>`
      SELECT message.message_id
      FROM message_turns AS turn
      JOIN session_messages AS message ON message.message_rowid = turn.message_rowid
      WHERE turn.turn_id = ${turnId}
        AND message.session_id = ${sessionId}
        AND message.role = ${ROLE.assistant}
      ORDER BY message.seq
    `.pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not load the run's minted message ids", {
          sessionId,
          cause
        })
      )
    )
    return rows.map((row) => row.message_id)
  }
)

const decodeTranscriptRows = Effect.fn("SqliteChatWriteStore.decodeTranscriptRows")(function* (
  rows: ReadonlyArray<TranscriptEnvelopeRow>,
  sessionId: string,
  operation: ChatWriteOperation
) {
  const messages: Array<StoredMessageEnvelope> = []
  let previousSequence = -1
  for (const row of rows) {
    if (!Number.isSafeInteger(row.seq) || row.seq < 0 || row.seq <= previousSequence) {
      return yield* writeError(
        operation,
        "corrupt",
        "The durable Chat transcript sequence is invalid",
        {
          sessionId
        }
      )
    }
    previousSequence = row.seq
    const message = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
      Effect.mapError((cause) =>
        writeError(operation, "corrupt", "The durable Chat transcript is corrupt", {
          sessionId,
          cause
        })
      )
    )
    const role = yield* Schema.decodeUnknownEffect(MessageRoleSchema)(row.role).pipe(
      Effect.mapError((cause) =>
        writeError(operation, "corrupt", "The durable Chat transcript role is invalid", {
          sessionId,
          cause
        })
      )
    )
    if (
      message.message_id !== row.message_id ||
      message.role !== role ||
      (message.client_id ?? null) !== row.client_id ||
      message.created_at !== row.created_at
    ) {
      return yield* writeError(
        operation,
        "corrupt",
        "The durable Chat transcript identity is invalid",
        {
          sessionId
        }
      )
    }
    messages.push(message)
  }
  return messages
})

export const appendMessagesInTransaction = Effect.fn("SqliteChatWriteStore.appendMessages")(
  function* (
    sql: SqlClient.SqlClient,
    sessionId: string,
    batch: ReadonlyArray<StoredMessageEnvelope>,
    timestamp: string,
    operation: ChatWriteOperation,
    turnId: string
  ) {
    const first = batch[0]
    if (first === undefined) return []
    const nextMessageSequence = yield* sql<{ readonly value: number }>`
    SELECT COALESCE(MAX(seq) + 1, 0) AS value
    FROM session_messages
    WHERE session_id = ${sessionId}
  `.pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not allocate message sequence", {
          sessionId,
          cause
        })
      )
    )
    const firstSequence = nextMessageSequence[0]?.value ?? 0
    let sequence = firstSequence
    const stamped: Array<StoredMessageEnvelope> = []
    for (const message of batch) {
      yield* rejectExistingMessageId(sql, sessionId, message, operation)
      const stampedMessage = { ...message, turn_id: turnId }
      const messageJson = yield* encodeJson(StoredMessageEnvelopeSchema, stampedMessage).pipe(
        Effect.mapError((cause) =>
          writeError(operation, "invalid", "Chat message cannot be encoded", {
            sessionId,
            cause
          })
        )
      )
      yield* sql`
      INSERT INTO session_messages (
        session_id, message_id, seq, role, message_json, client_id,
        created_at, search_text, author
      ) VALUES (
        ${sessionId}, ${message.message_id}, ${sequence}, ${message.role},
        ${messageJson}, ${message.client_id ?? null}, ${message.created_at},
        ${transcriptSearchText(message)}, ${messageAuthor(message)}
      )
    `.pipe(
        Effect.mapError((cause) =>
          writeError(operation, "storage", "Could not persist message", {
            sessionId,
            cause
          })
        )
      )
      stamped.push(stampedMessage)
      sequence += 1
    }
    yield* sql`
    UPDATE sessions
    SET active_message_count = active_message_count + ${stamped.length},
        visible_message_count = visible_message_count + ${visibleMessageCount(stamped)},
        last_activity = CASE WHEN archived_at IS NULL
          AND ${turnTouchesRecencySql(sql, { sessionId, turnId })} THEN ${timestamp} ELSE last_activity END
    WHERE session_id = ${sessionId}
  `.pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not update session messages", {
          sessionId,
          cause
        })
      )
    )
    yield* appendSessionTurn(sql, {
      sessionId,
      turnId,
      firstSequence,
      messages: batch
    }).pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not update session turn", {
          sessionId,
          cause
        })
      )
    )
    yield* releaseKeyMessageCopies(sql, sessionId, batch).pipe(
      Effect.mapError((cause) =>
        writeError(operation, "storage", "Could not settle admitted message copies", {
          sessionId,
          cause
        })
      )
    )
    return stamped
  }
)

export const hasToolIntent = (message: StoredMessageEnvelope | undefined): boolean =>
  message?.role === ROLE.assistant &&
  Array.isArray(message.tool_calls) &&
  message.tool_calls.length > 0

export const hasResumableTail = (
  messages: ReadonlyArray<StoredMessageEnvelope>,
  certifiedToolTail = false
): boolean => {
  const last = messages[messages.length - 1]
  if (last === undefined) return false
  if (
    last.role === ROLE.tool
      ? !certifiedToolTail
      : last.role !== ROLE.assistant || hasToolIntent(last)
  )
    return true
  const toolOutputs = new Set(
    messages.flatMap((message) =>
      message.role === ROLE.tool &&
      message.async_tool_launch === undefined &&
      message.tool_call_id !== undefined
        ? [message.tool_call_id]
        : []
    )
  )
  const launched = new Set(
    messages.flatMap((message) => {
      const launch = message.async_tool_launch
      return Predicate.isObject(launch) && typeof launch.call_id === "string"
        ? [launch.call_id]
        : []
    })
  )
  const unfinishedCall = messages.some(
    (message) =>
      message.role === ROLE.assistant &&
      Array.isArray(message.tool_calls) &&
      message.tool_calls.some(
        (call) =>
          Predicate.isObject(call) &&
          typeof call.id === "string" &&
          !toolOutputs.has(call.id) &&
          !launched.has(call.id)
      )
  )
  if (unfinishedCall) return true
  return [...launched].some((callId) => !toolOutputs.has(callId))
}
