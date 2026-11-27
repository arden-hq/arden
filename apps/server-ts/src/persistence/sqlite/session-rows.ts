import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SessionOwner, SessionPresentation } from "@arden-hq/protocol"
import type { Statement } from "effect/unstable/sql/Statement"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  SESSION_PARENT_STEP,
  SESSION_TYPE,
  type SessionParentStep
} from "@arden-hq/protocol/sessions"
import { SqlClient, type SqlError } from "effect/unstable/sql"

import type { JsonObject } from "../json.js"
import type { PersistenceDeps } from "./deps.js"
import type { SessionLifecycleEventError, SessionLifecycleEvents } from "../sessions/events.js"
import type { SpaceId } from "../space-job-id.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { ChatWriteConflictError, ChatWriteError, type ChatWriteFailure } from "../chat/store.js"
import { JOB_PURPOSE, type JobPurpose } from "../job-classification.js"
import {
  MessageRoleSchema,
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  visibleMessageCount
} from "../transcript/model.js"
import { SessionReadState, SessionReadStateError } from "../sessions/read-state.js"
import { SessionStoreError } from "../sessions/store.js"
import { decodeJson } from "./json.js"
import { conversationMessagePredicate, messageTurnIdSql } from "./turns.js"
import { ownerJoin } from "./automation-rows.js"
import { type SessionForkOrigin, SessionForkOriginSchema } from "../sessions/fork-origin.js"

export class ActiveContextError extends Schema.TaggedError<ActiveContextError>()(
  "ActiveContextError",
  {
    reason: Schema.Literals(["corrupt", "invalid"] as const),
    message: Schema.String,
    sessionId: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

interface BoundsRow {
  readonly context_from_seq: number | null
  readonly context_head_seq: number | null
  readonly active_message_count: number
}

interface ActiveRow {
  readonly seq: number
  readonly message_id: string
  readonly role: string
  readonly message_json: string
  readonly client_id: string | null
  readonly created_at: string
}

const loadBounds = Effect.fn("ActiveContext.loadBounds")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<BoundsRow>`
    SELECT context_from_seq, context_head_seq, active_message_count
    FROM sessions WHERE session_id = ${sessionId}
  `
  const row = rows[0]
  if (row === undefined) {
    return yield* new ActiveContextError({
      reason: "invalid",
      message: "This chat no longer exists.",
      sessionId
    })
  }
  if (row.context_from_seq === null) {
    return yield* new ActiveContextError({
      reason: "corrupt",
      message: "This chat has no active context window",
      sessionId
    })
  }
  return { from: row.context_from_seq, head: row.context_head_seq, count: row.active_message_count }
})

const windowRows = <Row extends object>(
  sql: SqlClient.SqlClient,
  sessionId: string,
  bounds: { readonly from: number; readonly head: number | null },
  columns: "ids" | "envelopes"
) => sql<Row>`
  SELECT m.seq, m.message_id
    ${columns === "envelopes" ? sql`, m.role, m.message_json, m.client_id, m.created_at` : sql``}
  FROM session_messages AS m
  WHERE m.session_id = ${sessionId}
    AND (m.seq >= ${bounds.from} OR m.seq = ${bounds.head})
    AND ${visible(sql)}
  ORDER BY m.seq IS ${bounds.head} DESC, m.seq ASC
`

const visible = (sql: SqlClient.SqlClient) => sql`NOT EXISTS (
  SELECT 1 FROM session_context_hidden AS hidden
  WHERE hidden.session_id = m.session_id AND hidden.seq = m.seq
)`

const newestRow = Effect.fn("ActiveContext.newestRow")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  bounds: { readonly from: number; readonly head: number | null }
) {
  const rows = yield* sql<ActiveRow>`
    SELECT m.seq, m.message_id, m.role, m.message_json, m.client_id, m.created_at
    FROM session_messages AS m
    WHERE m.session_id = ${sessionId} AND m.seq >= ${bounds.from}
      AND m.seq IS NOT ${bounds.head} AND ${visible(sql)}
    ORDER BY m.seq DESC LIMIT 1
  `
  if (rows[0] !== undefined || bounds.head === null) return rows[0]
  const head = yield* sql<ActiveRow>`
    SELECT m.seq, m.message_id, m.role, m.message_json, m.client_id, m.created_at
    FROM session_messages AS m
    WHERE m.session_id = ${sessionId} AND m.seq = ${bounds.head}
  `
  return head[0]
})

const requireCount = (sessionId: string, expected: number, found: number) =>
  found === expected
    ? Effect.void
    : Effect.fail(
        new ActiveContextError({
          reason: "corrupt",
          message: "The active context does not match active_message_count",
          sessionId
        })
      )

export const loadActiveContext = Effect.fn("ActiveContext.load")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const bounds = yield* loadBounds(sql, sessionId)
  const rows = yield* windowRows<ActiveRow>(sql, sessionId, bounds, "envelopes")
  yield* requireCount(sessionId, bounds.count, rows.length)
  return yield* Effect.forEach(rows, (row) => decodeRow(sessionId, row))
})

export const loadActiveIds = Effect.fn("ActiveContext.loadIds")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const bounds = yield* loadBounds(sql, sessionId)
  const rows = yield* windowRows<Pick<ActiveRow, "message_id">>(sql, sessionId, bounds, "ids")
  yield* requireCount(sessionId, bounds.count, rows.length)
  return rows.map((row) => row.message_id)
})

export const loadLastActiveMessage = Effect.fn("ActiveContext.loadLast")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const bounds = yield* loadBounds(sql, sessionId)
  const row = yield* newestRow(sql, sessionId, bounds)
  if (row === undefined) {
    yield* requireCount(sessionId, bounds.count, 0)
    return undefined
  }
  return yield* decodeRow(sessionId, row)
})

export const loadActiveTail = Effect.fn("ActiveContext.loadTail")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  limit: number
) {
  if (limit <= 0) return []
  const bounds = yield* loadBounds(sql, sessionId)
  const rows = yield* sql<ActiveRow>`
    SELECT m.seq, m.message_id, m.role, m.message_json, m.client_id, m.created_at
    FROM session_messages AS m
    WHERE m.session_id = ${sessionId}
      AND (m.seq >= ${bounds.from} OR m.seq = ${bounds.head})
      AND ${visible(sql)}
    ORDER BY m.seq IS ${bounds.head} ASC, m.seq DESC
    LIMIT ${limit}
  `
  if (rows.length !== Math.min(bounds.count, limit)) {
    return yield* new ActiveContextError({
      reason: "corrupt",
      message: "The active context does not match active_message_count",
      sessionId
    })
  }
  return yield* Effect.forEach([...rows].reverse(), (row) => decodeRow(sessionId, row))
})

export const hideFromActiveContext = Effect.fn("ActiveContext.hide")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  seq: number
) {
  yield* sql`INSERT OR IGNORE INTO session_context_hidden (session_id, seq)
    VALUES (${sessionId}, ${seq})`
})

const ID_CHUNK = 500

export const replaceActiveContext = Effect.fn("ActiveContext.replace")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  messages: ReadonlyArray<StoredMessageEnvelope>
) {
  const ids = messages.map((message) => message.message_id)
  const seqById = new Map<string, number>()
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const rows = yield* sql<Pick<ActiveRow, "seq" | "message_id">>`
      SELECT seq, message_id FROM session_messages
      WHERE session_id = ${sessionId} AND message_id IN ${sql.in(ids.slice(start, start + ID_CHUNK))}
    `
    for (const row of rows) seqById.set(row.message_id, row.seq)
  }
  const seqs = ids.flatMap((id) => {
    const seq = seqById.get(id)
    return seq === undefined ? [] : [seq]
  })
  if (seqs.length !== ids.length) {
    return yield* new ActiveContextError({
      reason: "invalid",
      message:
        "This chat’s saved context no longer matches its messages. Reopen the chat, or start a new one if this keeps happening.",
      sessionId
    })
  }
  const head = ascending(seqs) ? null : (seqs[0] ?? null)
  if (head !== null && !ascending(seqs.slice(1))) {
    return yield* new ActiveContextError({
      reason: "invalid",
      message:
        "This chat’s saved context no longer matches its messages. Reopen the chat, or start a new one if this keeps happening.",
      sessionId
    })
  }
  yield* writeWindow(sql, sessionId, {
    seqs,
    head,
    count: messages.length,
    visible: visibleMessageCount(messages)
  })
})

const writeWindow = Effect.fn("ActiveContext.writeWindow")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  window: {
    readonly seqs: ReadonlyArray<number>
    readonly head: number | null
    readonly count: number
    readonly visible: number | null
  }
) {
  const listed = window.head === null ? window.seqs : window.seqs.slice(1)
  const newest = yield* sql<{ readonly seq: number | null }>`
    SELECT MAX(seq) AS seq FROM session_messages WHERE session_id = ${sessionId}
  `
  const from = listed[0] ?? (window.head === null ? (newest[0]?.seq ?? -1) + 1 : window.head + 1)
  yield* sql`
    UPDATE sessions
    SET context_from_seq = ${from}, context_head_seq = ${window.head},
        active_message_count = ${window.count},
        visible_message_count = COALESCE(${window.visible}, visible_message_count)
    WHERE session_id = ${sessionId}
  `
  yield* sql`DELETE FROM session_context_hidden WHERE session_id = ${sessionId}`
  yield* sql`
    INSERT INTO session_context_hidden (session_id, seq)
    SELECT ${sessionId}, m.seq FROM session_messages AS m
    WHERE m.session_id = ${sessionId} AND m.seq >= ${from}
      AND m.seq NOT IN (SELECT value FROM json_each(${JSON.stringify(window.seqs)}))
  `
})

const ascending = (values: ReadonlyArray<number>): boolean =>
  values.every((value, index) => index === 0 || value > (values[index - 1] ?? value))

const decodeRow = Effect.fn("ActiveContext.decodeRow")(function* (
  sessionId: string,
  row: ActiveRow
) {
  const corrupt = (message: string) => (cause?: unknown) =>
    new ActiveContextError({
      reason: "corrupt",
      message,
      sessionId,
      ...(cause === undefined ? {} : { cause })
    })
  const message = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
    Effect.mapError(corrupt("The durable Chat transcript is corrupt"))
  )
  const role = yield* Schema.decodeUnknownEffect(MessageRoleSchema)(row.role).pipe(
    Effect.mapError(corrupt("The durable Chat transcript role is invalid"))
  )
  if (
    message.message_id !== row.message_id ||
    message.role !== role ||
    (message.client_id ?? null) !== row.client_id ||
    message.created_at !== row.created_at
  ) {
    return yield* corrupt("The durable Chat transcript identity is invalid")()
  }
  return message
})

export type ChatWriteOperation = ChatWriteError["operation"]

export const writeError = (
  operation: ChatWriteOperation,
  reason: "invalid" | "not_found" | "corrupt" | "storage" | "terminal",
  message: string,
  fields: { readonly sessionId?: string; readonly runId?: string; readonly cause?: unknown } = {}
): ChatWriteError =>
  new ChatWriteError({
    operation,
    reason,
    message,
    ...(fields.sessionId === undefined ? {} : { sessionId: fields.sessionId }),
    ...(fields.runId === undefined ? {} : { runId: fields.runId }),
    ...(fields.cause === undefined ? {} : { cause: fields.cause })
  })

export const mapFailure =
  (
    operation: ChatWriteOperation,
    fields: { readonly sessionId?: string; readonly runId?: string } = {}
  ): ((cause: unknown) => ChatWriteFailure) =>
  (cause: unknown): ChatWriteFailure =>
    cause instanceof ChatWriteError || cause instanceof ChatWriteConflictError
      ? cause
      : writeError(operation, "storage", "Could not complete chat write", { ...fields, cause })

export const validateInput = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
  operation: ChatWriteOperation
): Effect.Effect<S["Type"], ChatWriteError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError((cause) =>
      writeError(operation, "invalid", "Invalid chat write input", { cause })
    )
  )

const error = (operation: "mark", sessionId: string, message: string, cause?: unknown) =>
  new SessionReadStateError({
    operation,
    sessionId,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export const makeSessionReadState = ({
  writer,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "sessionEvents">): SessionReadState["Service"] => {
  const sql = writer.sql
  const mark = Effect.fn("SqliteSessionReadState.mark")(function* (sessionId: string) {
    const accessedAt = DateTime.formatIso(yield* DateTime.now)
    const marked = yield* writer
      .transact(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly session_id: string }>`
        UPDATE sessions
        SET has_unread = 0, last_accessed_at = ${accessedAt}
        WHERE session_id = ${sessionId} AND archived_at IS NULL
        RETURNING session_id
      `
          if (rows.length === 0) return false
          yield* sessionEvents.appendInTransaction("session_activity", sessionId)
          return true
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SessionReadStateError
            ? cause
            : error("mark", sessionId, "Could not mark Session read", cause)
        )
      )
    return marked ? { hasUnread: false } : null
  })

  return SessionReadState.of({ mark })
}

const NO_OWNER: SessionOwner = { kind: "none" }

export const readableConversationSql = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`(session_type = 'chat' AND parent_session_id IS NULL AND parent_message_id IS NULL)`

interface PresentationRow {
  readonly conversation_space_id: string | null
  readonly session_id: string
  readonly session_type: string
  readonly name: string | null
  readonly parent_session_id: string | null
  readonly parent_message_id: string | null
  readonly parent_name: string | null
  readonly purpose: JobPurpose | null
  readonly task_id: string | null
  readonly job_name: string | null
  readonly owner_space_id: string | null
  readonly owner_task_id: string | null
  readonly space_name: string | null
  readonly task_name: string | null
}

export const sessionPresentations = Effect.fn("Sessions.presentation")(function* (
  sql: SqlClient.SqlClient,
  ids: ReadonlyArray<string>
) {
  if (ids.length === 0) return new Map<string, SessionPresentation>()
  const ownerSpace = sql`COALESCE(task.owner_space_id, item.space_id, job_key.space_id)`
  const rows = yield* sql<PresentationRow>`
    SELECT conversation.space_id AS conversation_space_id, s.session_id, s.session_type, s.name, s.parent_session_id, s.parent_message_id,
      parent.name AS parent_name,
      COALESCE(task.purpose, job_key.purpose) AS purpose,
      task.task_id, task.name AS job_name, ${ownerSpace} AS owner_space_id,
      item.item_id AS owner_task_id, space.name AS space_name, item.text AS task_name
    FROM sessions AS s
    LEFT JOIN space_conversations AS conversation ON conversation.session_id = s.session_id
    LEFT JOIN sessions AS parent ON parent.session_id = s.parent_session_id
    ${ownerJoin(sql, sql`s.origin_automation_id`)}
    LEFT JOIN spaces AS space ON space.space_id = ${ownerSpace}
    WHERE s.session_id IN ${sql.in(ids)}
  `
  return new Map(rows.map((row) => [row.session_id, presentation(row)]))
})

const presentation = (row: PresentationRow): SessionPresentation => {
  const topLevelChat =
    row.session_type === SESSION_TYPE.chat &&
    row.parent_session_id === null &&
    row.parent_message_id === null
  if (topLevelChat) {
    return { kind: "conversation", role: row.conversation_space_id === null ? "topic" : "space" }
  }
  if (
    row.session_type === SESSION_TYPE.chat &&
    row.parent_session_id !== null &&
    row.parent_message_id === null
  ) {
    return {
      kind: "execution",
      label: "Side chat",
      title: row.name?.trim() || "Side chat",
      owner: {
        kind: "session",
        id: row.parent_session_id,
        name: row.parent_name?.trim() || "Parent chat"
      }
    }
  }
  if (row.session_type === SESSION_TYPE.agent) {
    return {
      kind: "execution",
      label: "Agent",
      title: row.name?.trim() || "Agent",
      owner:
        row.parent_session_id === null
          ? NO_OWNER
          : {
              kind: "session",
              id: row.parent_session_id,
              name: row.parent_name?.trim() || "Parent chat"
            }
    }
  }
  switch (row.purpose) {
    case JOB_PURPOSE.taskExecution:
      return {
        kind: "execution",
        label: "Task worker",
        title: `${row.task_name || row.job_name || "Task"} · Worker`,
        owner:
          row.owner_task_id === null
            ? NO_OWNER
            : { kind: "task", id: row.owner_task_id, name: row.task_name || row.job_name || "Task" }
      }
    case JOB_PURPOSE.userAutomation:
      return {
        kind: "execution",
        label: "Automation",
        title: row.name?.trim() || row.job_name || "Automation",
        owner:
          row.task_id === null
            ? NO_OWNER
            : { kind: "automation", id: row.task_id, name: row.job_name || "Automation" }
      }
    case JOB_PURPOSE.system:
      return {
        kind: "execution",
        label: "System",
        title: row.name?.trim() || row.job_name || "System run",
        owner: NO_OWNER
      }
    case null:
      return {
        kind: "execution",
        label: "Agent",
        title: row.name?.trim() || "Run transcript",
        owner:
          row.parent_session_id === null
            ? NO_OWNER
            : {
                kind: "session",
                id: row.parent_session_id,
                name: row.parent_name?.trim() || "Parent chat"
              }
      }
  }
}

export const prepareForkContext = Effect.fn("SessionFork.prepareContext")(function* (input: {
  readonly history: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly parentSessionId: string
  readonly forkId: string
  readonly closeOpenCall: (callId: string) => string
  readonly timestamp: string
  readonly operation: "spawn_agent" | "fork_session"
  readonly presentation: "preserve" | "inherited"
}) {
  const kept = input.history.filter((message) => message.role !== ROLE.system)
  const completedToolCalls = new Set(
    kept.flatMap((message) =>
      message.role === ROLE.tool &&
      message.async_tool_launch === undefined &&
      typeof message.tool_call_id === "string"
        ? [message.tool_call_id]
        : []
    )
  )
  const open = kept.flatMap((message) => {
    if (message.role !== ROLE.assistant || !Array.isArray(message.tool_calls)) return []
    return message.tool_calls.flatMap((call: unknown) => {
      const id = typeof call === "object" && call !== null && "id" in call ? call.id : undefined
      return typeof id === "string" && !completedToolCalls.has(id) ? [id] : []
    })
  })
  const closing = open.map((id): Readonly<Record<string, unknown>> => ({
    message_id: `fork-close:${id}`,
    role: ROLE.tool,
    tool_call_id: id,
    content: input.closeOpenCall(id)
  }))
  return yield* Effect.forEach([...kept, ...closing], (message, index) => {
    const { turn_id: _turn, ...fields } = message
    return Schema.decodeUnknownEffect(StoredMessageEnvelopeSchema)({
      ...fields,
      message_id:
        typeof fields.message_id === "string" && fields.message_id.length > 0
          ? fields.message_id
          : `fork:${input.forkId}:${index}`,
      created_at: typeof fields.created_at === "string" ? fields.created_at : input.timestamp,
      ...(input.presentation === "inherited" ? { forked_from: input.parentSessionId } : {})
    }).pipe(
      Effect.mapError((cause) =>
        writeError(input.operation, "invalid", "The parent's history cannot be forked", {
          sessionId: input.parentSessionId,
          cause
        })
      )
    )
  })
})

export const makeSessionForkOrigin = Effect.fn("SessionFork.makeOrigin")(function* (input: {
  readonly sourceSessionId: string
  readonly sourceSessionRef: string | null
  readonly throughSequence: number
  readonly sourceMessageId: string | null
  readonly createdAt: string
}) {
  return yield* Schema.decodeUnknownEffect(SessionForkOriginSchema)(input).pipe(
    Effect.mapError((cause) => new Error("Fork origin is invalid", { cause }))
  )
})

export const sessionForkOriginMetadata = (origin: SessionForkOrigin): JsonObject => ({
  sourceSessionId: origin.sourceSessionId,
  sourceSessionRef: origin.sourceSessionRef,
  throughSequence: origin.throughSequence,
  sourceMessageId: origin.sourceMessageId,
  createdAt: origin.createdAt
})

interface SessionInsertBase {
  readonly sessionId: string
  readonly publicRef: string
  readonly startedAt: string
  readonly name: string | null
  readonly metadata: string
  readonly spaceId: string | null
  readonly chatModel: string | null
  readonly originAutomationId: string | null
}

interface OwnerChatInsert extends SessionInsertBase {
  readonly type: "chat"
  readonly spaceId: SpaceId
  readonly originAutomationId: null
  readonly parent: null
}

interface ChildChatInsert extends SessionInsertBase {
  readonly type: "chat"
  readonly parent: { readonly sessionId: string; readonly messageId: string | null }
}

interface ChannelSessionInsert extends SessionInsertBase {
  readonly type: "channel"
}

interface AgentSessionInsert extends SessionInsertBase {
  readonly type: "agent"
  readonly parent: {
    readonly sessionId: string
    readonly runId: string
    readonly toolCallId: string
  }
}

type SessionInsert = OwnerChatInsert | ChildChatInsert | ChannelSessionInsert | AgentSessionInsert

interface AnnouncedSession<A, E, R> {
  readonly kind: "announce"
  readonly events: SessionLifecycleEvents["Service"]
  readonly complete: Effect.Effect<A, E, R>
}

interface SilentSession {
  readonly kind: "silent"
  readonly reason: "worker_channel" | "run_session" | "branch"
}

export function insertSession<A, E, R>(options: {
  readonly sql: SqlClient.SqlClient
  readonly session: SessionInsert
  readonly lifecycle: AnnouncedSession<A, E, R>
}): Effect.Effect<A, SqlError.SqlError | E | SessionLifecycleEventError, R | UnitOfWork>
export function insertSession(options: {
  readonly sql: SqlClient.SqlClient
  readonly session: SessionInsert
  readonly lifecycle: SilentSession
}): Effect.Effect<void, SqlError.SqlError>
export function insertSession<A, E, R>({
  sql,
  session,
  lifecycle
}: {
  readonly sql: SqlClient.SqlClient
  readonly session: SessionInsert
  readonly lifecycle: AnnouncedSession<A, E, R> | SilentSession
}): Effect.Effect<A | void, SqlError.SqlError | E | SessionLifecycleEventError, R | UnitOfWork> {
  const parent = parentLinks(session)
  const insert = sql`INSERT INTO sessions (
    session_id, public_ref, started_at, last_activity, metadata,
    name, session_type, origin_automation_id, parent_session_id,
    parent_run_id, parent_tool_call_id, parent_message_id, space_id,
    chat_model, context_generation, active_message_count, visible_message_count,
    context_from_seq
  ) VALUES (
    ${session.sessionId}, ${session.publicRef}, ${session.startedAt}, ${session.startedAt},
    ${session.metadata}, ${session.name}, ${session.type},
    ${session.originAutomationId}, ${parent.sessionId}, ${parent.runId}, ${parent.toolCallId},
    ${parent.messageId}, ${session.spaceId}, ${session.chatModel}, 0, 0, 0, 0
  )`
  if (lifecycle.kind === "silent") return Effect.asVoid(insert)
  return insert.pipe(
    Effect.andThen(lifecycle.complete),
    Effect.tap(() => lifecycle.events.appendInTransaction("session_created", session.sessionId))
  )
}

const parentLinks = (session: SessionInsert) => {
  switch (session.type) {
    case SESSION_TYPE.chat:
      return {
        sessionId: session.parent?.sessionId ?? null,
        runId: null,
        toolCallId: null,
        messageId: session.parent?.messageId ?? null
      }
    case SESSION_TYPE.channel:
      return { sessionId: null, runId: null, toolCallId: null, messageId: null }
    case SESSION_TYPE.agent:
      return { ...session.parent, messageId: null }
  }
}

export const turnTouchesRecencySql = (
  sql: SqlClient.SqlClient,
  options: { readonly sessionId: string; readonly turnId: string }
): Statement<Row> => sql`(
  NOT EXISTS (SELECT 1 FROM session_messages AS update_input
    WHERE update_input.session_id = ${options.sessionId} AND update_input.message_id = ${options.turnId}
      AND json_type(update_input.message_json, '$.update') = 'object')
  OR EXISTS (SELECT 1 FROM session_messages AS m
    WHERE m.session_id = ${options.sessionId}
      AND ${messageTurnIdSql(sql, "m")} = ${options.turnId}
      AND m.role = ${ROLE.assistant}
      AND ${conversationMessagePredicate(sql)}))`

export const liftChat = Effect.fn("SessionUnread.liftChat")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: Pick<
    SessionLifecycleEvents["Service"],
    "appendEventInTransaction" | "appendInTransaction"
  >,
  options: { readonly sessionId: string; readonly at: string }
) {
  const rows = yield* sql<{ readonly session_id: string }>`UPDATE sessions
    SET last_activity = ${options.at},
      has_unread = CASE WHEN ${readableConversationSql(sql)} THEN 1 ELSE has_unread END
    WHERE session_id = ${options.sessionId} AND archived_at IS NULL
    RETURNING session_id`
  if (rows.length > 0)
    yield* sessionEvents.appendInTransaction("session_activity", options.sessionId)
})

export const sessionOriginQuery = `
  CASE
    WHEN json_extract(s.metadata, '$.capture.at') IS NOT NULL THEN 'capture'
    WHEN json_extract(s.metadata, '$.onboarding.at') IS NOT NULL THEN 'onboarding'
  END
`

export const parentTurnIdQuery = (alias: string): string => `(
  SELECT json_extract(pr.metadata_json, '$.turn_id') FROM chat_runs AS pr
  WHERE pr.run_id = ${alias}.parent_run_id
)`

export const sessionOriginColumns = `${sessionOriginQuery} AS origin, (
  SELECT spawn.parent_tool_call_id FROM tool_calls AS spawn
  WHERE spawn.run_id = s.parent_run_id AND spawn.tool_call_id = s.parent_tool_call_id
) AS parent_step_tool_call_id, ${parentTurnIdQuery("s")} AS parent_turn_id`

export interface ParentStepRow {
  readonly parent_tool_call_id: string | null
  readonly parent_step_tool_call_id: string | null
  readonly parent_turn_id: string | null
}

export const sessionParentStep = (row: ParentStepRow): SessionParentStep =>
  row.parent_step_tool_call_id === null
    ? { kind: SESSION_PARENT_STEP.none }
    : { kind: SESSION_PARENT_STEP.step, tool_call_id: row.parent_step_tool_call_id }

export const latestSessionRunQuery = `
  SELECT candidate.run_id
  FROM chat_runs AS candidate
  WHERE candidate.session_id = s.session_id
  ORDER BY candidate.updated_at DESC, candidate.started_at DESC, candidate.run_id DESC
  LIMIT 1
`

export interface BranchMessageRow {
  readonly seq: number
  readonly message_id: string
  readonly role: string
  readonly message_json: string
  readonly client_id: string | null
  readonly created_at: string
}

export const OptionalInputTokens = Schema.NullOr(Schema.Natural)

const MessageListSchema = Schema.Array(StoredMessageEnvelopeSchema)

export const messageListEquivalent = Schema.toEquivalence(MessageListSchema)

export const storeError = (
  operation: SessionStoreError["operation"],
  reason: "invalid" | "not_found" | "conflict" | "storage",
  message: string,
  sessionId?: string,
  cause?: unknown
): SessionStoreError =>
  new SessionStoreError({
    operation,
    reason,
    message,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cause === undefined ? {} : { cause })
  })

export const sessionIdSchema = Schema.NonEmptyString

export const sessionNameSchema = Schema.Trimmed.check(Schema.isMinLength(1))

export const decodeTranscriptRow = Effect.fn("SqliteSessionStore.decodeTranscriptRow")(function* (
  row: BranchMessageRow,
  context: {
    readonly operation: "branch" | "clear" | "revert"
    readonly sessionId: string
    readonly label: "Source transcript" | "Session transcript"
  }
) {
  const { operation, sessionId, label } = context
  const message = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
    Effect.mapError((cause) =>
      storeError(operation, "storage", `${label} message is corrupt`, sessionId, cause)
    )
  )
  const clientId = yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.NonEmptyString))(
    message.client_id ?? null
  ).pipe(
    Effect.mapError((cause) =>
      storeError(operation, "storage", `${label} client id is corrupt`, sessionId, cause)
    )
  )
  if (
    row.message_id !== message.message_id ||
    row.role !== message.role ||
    row.client_id !== clientId ||
    row.created_at !== message.created_at
  ) {
    return yield* storeError(
      operation,
      "storage",
      `${label} row disagrees with its message`,
      sessionId
    )
  }
  return message
})
