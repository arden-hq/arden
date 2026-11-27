import type { ChatProjectionEvent, SessionPresentation } from "@arden-hq/protocol"
import { DateTime, Effect, Schema } from "effect"
import {
  IsoDateTimeStringSchema,
  RuntimeRunStatusSchema,
  SessionTypeSchema
} from "@arden-hq/protocol/effect/common"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  SESSION_LIST_SCOPE,
  SESSION_LIST_SORT,
  type SessionType
} from "@arden-hq/protocol/sessions"
import { isActiveRunStatus } from "@arden-hq/protocol/runs"
import { journalHeadSequenceSql } from "@arden-hq/journal/effect"
import { withFileNames } from "@arden-hq/protocol/chat"

import type { PersistenceDeps } from "./deps.js"
import { JsonObjectSchema } from "../json.js"
import { StoredForkSchema } from "../sessions/fork.js"
import { activeRunStatusList } from "./status-sets.js"
import { decodeJson, decodeJsonWith, encodeJson, encodeJsonWith } from "./json.js"
import { descendantsFollowRoot, ownerChatSpace, subtreeWorking } from "./space-row.js"
import { makeBranchCreation } from "./session-branch-create.js"
import { makeEnsureSpaceConversation } from "./space-jobs.js"
import { makeSessionArchive } from "./session-archive.js"
import { makeSessionContext } from "./session-context.js"
import { makeSessionLifecycle, makeSessionOnboarding } from "./session-lifecycle.js"
import {
  messageAuthor,
  StoredMessageEnvelopeSchema,
  visibleMessageCount
} from "../transcript/model.js"
import { pendingDecisionCards } from "./run-question-read.js"
import { previewLine } from "../transcript/preview-line.js"
import { recordedHistoryReader } from "./recorded-history.js"
import { sessionForkOriginFromMetadata } from "../sessions/fork-origin.js"
import {
  latestSessionRunQuery,
  loadActiveContext,
  parentTurnIdQuery,
  sessionIdSchema,
  sessionOriginColumns,
  sessionParentStep,
  sessionPresentations,
  storeError
} from "./session-rows.js"
import { startCaptureAfterCopies } from "./memory.js"
import { transcriptSearchText } from "../transcript/search-text.js"
import {
  SESSION_IDS_PER_LIST,
  type SessionListQuery,
  SessionStore,
  SessionStoreError,
  type StoredSession
} from "../sessions/store.js"
import { type CaptureForward, CaptureForwardSchema } from "../sessions/capture.js"
import { type StoredTriage, StoredTriageSchema } from "../sessions/triage.js"
import { userAutomationSql } from "./authority-sql.js"

const sessionListOptionsSchema = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NonEmptyString),
  scope: Schema.optionalKey(Schema.Literals(Object.values(SESSION_LIST_SCOPE))),
  live: Schema.optionalKey(Schema.Boolean),
  parentSessionIds: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(100))
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 501 }))),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  sort: Schema.optionalKey(Schema.Literals(Object.values(SESSION_LIST_SORT))),
  cursor: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String,
      sessionId: Schema.NonEmptyString
    })
  ),
  sessionRef: Schema.optionalKey(Schema.NonEmptyString),
  includeArchived: Schema.optionalKey(Schema.Boolean),
  sessionIds: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(SESSION_IDS_PER_LIST))
  )
}).check(
  Schema.makeFilter((options) =>
    options.cursor === undefined || options.offset === undefined
      ? undefined
      : "session-list cursor and offset are mutually exclusive"
  )
)

const nullableText = Schema.NullOr(Schema.String)
const nullableId = Schema.NullOr(Schema.NonEmptyString)
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const storedSessionColumns = {
  session_id: Schema.NonEmptyString,
  public_ref: Schema.String,
  started_at: IsoDateTimeStringSchema,
  last_activity: IsoDateTimeStringSchema,
  last_accessed_at: Schema.NullOr(IsoDateTimeStringSchema),
  name: nullableText,
  message_count: count,
  space_id: nullableText,
  chat_model: nullableText,
  origin_automation_id: nullableText,
  parent_session_id: nullableText,
  parent_run_id: nullableText,
  parent_turn_id: nullableText,
  parent_tool_call_id: nullableText,
  parent_message_id: nullableText
}

const StoredSessionColumnsSchema = Schema.Struct(storedSessionColumns)

const SessionListRowSchema = Schema.Struct({
  agent_workspace: nullableText,
  ...storedSessionColumns,
  session_type: Schema.NullOr(SessionTypeSchema),
  space_name: nullableText,
  archived_at: Schema.NullOr(IsoDateTimeStringSchema),
  has_unread: Schema.Number,
  latest_event_seq: count,
  checkpoint_seq: count,
  run_id: nullableId,
  run_turn_id: nullableText,
  run_status: Schema.NullOr(RuntimeRunStatusSchema),
  run_error_code: nullableText,
  run_stop_reason: nullableText,
  pending_approvals_count: count,
  pending_connections_count: count,
  triage_json: Schema.NullOr(Schema.String),
  fork_json: Schema.NullOr(Schema.String),
  fork_metadata_json: Schema.String,
  thread_source_id: Schema.NullOr(Schema.String),
  thread_source_ref: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.Literals(["capture", "onboarding"])),
  parent_step_tool_call_id: nullableText
})

const ArchivedSessionRowSchema = Schema.Struct({
  ...storedSessionColumns,
  session_type: SessionTypeSchema,
  archived_at: IsoDateTimeStringSchema,
  first_text: Schema.NullOr(Schema.String)
})

type SessionListRow = (typeof SessionListRowSchema)["Encoded"]
type ArchivedSessionRow = (typeof ArchivedSessionRowSchema)["Encoded"]

const storedSession = (
  row: (typeof StoredSessionColumnsSchema)["Type"],
  sessionType: SessionType
): StoredSession => ({
  sessionId: row.session_id,
  publicRef: row.public_ref,
  startedAt: row.started_at,
  lastActivity: row.last_activity,
  lastAccessedAt: row.last_accessed_at ?? undefined,
  name: row.name ?? undefined,
  messageCount: row.message_count,
  spaceId: row.space_id ?? undefined,
  chatModel: row.chat_model ?? undefined,
  sessionType,
  originAutomationId: row.origin_automation_id ?? undefined,
  parentSessionId: row.parent_session_id ?? undefined,
  parentRunId: row.parent_run_id ?? undefined,
  parentTurnId: row.parent_turn_id ?? undefined,
  parentToolCallId: row.parent_tool_call_id ?? undefined,
  parentMessageId: row.parent_message_id ?? undefined
})

const listItem = Effect.fn("SqliteSessionStore.listItem")(function* (
  raw: SessionListRow,
  presentation: SessionPresentation
) {
  const row = yield* Schema.decodeUnknownEffect(SessionListRowSchema)(raw).pipe(
    Effect.mapError((cause) =>
      storeError("list", "storage", "Stored session list row is corrupt", raw.session_id, cause)
    )
  )
  if (row.run_id !== null && !row.run_turn_id) {
    return yield* storeError(
      "list",
      "storage",
      "Stored Chat run has no durable turn id",
      row.session_id
    )
  }
  const triage =
    row.triage_json === null
      ? undefined
      : yield* decodeJsonWith(StoredTriageSchema, row.triage_json, (cause) =>
          storeError("list", "storage", "Stored triage decision is corrupt", row.session_id, cause)
        )
  const fork =
    row.fork_json === null
      ? undefined
      : yield* decodeJsonWith(StoredForkSchema, row.fork_json, (cause) =>
          storeError("list", "storage", "Stored fork origin is corrupt", row.session_id, cause)
        )
  const forkMetadata = yield* decodeJsonWith(JsonObjectSchema, row.fork_metadata_json, (cause) =>
    storeError("list", "storage", "Stored session metadata is corrupt", row.session_id, cause)
  )
  const forkOrigin = sessionForkOriginFromMetadata(forkMetadata, row.started_at)
  const runStatus = row.run_status
  return {
    ...storedSession(row, row.session_type ?? "chat"),
    parentStep: sessionParentStep(row),
    presentation,
    spaceName: row.space_name ?? undefined,
    archivedAt: row.archived_at ?? undefined,
    hasUnread: row.has_unread !== 0,
    latestRun:
      runStatus === null
        ? undefined
        : {
            status: runStatus,
            errorCode: row.run_error_code ?? undefined,
            stopReason: row.run_stop_reason ?? undefined
          },
    activeRun:
      row.run_id !== null && row.run_turn_id && runStatus !== null && isActiveRunStatus(runStatus)
        ? { runId: row.run_id, turnId: row.run_turn_id }
        : undefined,
    checkpointSeq: row.checkpoint_seq,
    latestEventSeq: row.latest_event_seq,
    pendingApprovalsCount: row.pending_approvals_count,
    pendingConnectionsCount: row.pending_connections_count,
    triage,
    fork,
    forkOrigin,
    threadSource:
      row.thread_source_id === null
        ? undefined
        : { sessionId: row.thread_source_id, sessionRef: row.thread_source_ref },
    summary: row.summary ?? undefined,
    agentWorkspace: row.agent_workspace ?? undefined,
    latestRunId: row.run_id ?? undefined,
    origin: row.origin ?? undefined
  }
})

const archivedListItem = Effect.fn("SqliteSessionStore.archivedListItem")(function* (
  raw: ArchivedSessionRow
) {
  const row = yield* Schema.decodeUnknownEffect(ArchivedSessionRowSchema)(raw).pipe(
    Effect.mapError((cause) =>
      storeError(
        "list_archived",
        "storage",
        "Stored archived session row is corrupt",
        raw.session_id,
        cause
      )
    )
  )
  return {
    ...storedSession(row, row.session_type),
    archivedAt: row.archived_at,
    firstLine: previewLine(row.first_text === null ? null : withFileNames(row.first_text))
  }
})

const makeSessionListing = ({
  reader,
  chatEvents
}: Pick<PersistenceDeps, "reader" | "chatEvents">) => {
  const list = Effect.fn("SqliteSessionStore.list")(function* (query?: SessionListQuery) {
    const input = yield* Schema.decodeUnknownEffect(sessionListOptionsSchema)(query ?? {}).pipe(
      Effect.mapError((cause) =>
        storeError("list", "invalid", "Invalid session-list options", undefined, cause)
      )
    )
    const limit = input.limit ?? 100
    const offset = input.offset ?? 0
    const sort = input.sort ?? "activity"
    const spaceFilter =
      input.spaceId === undefined ? reader`` : reader`AND s.space_id = ${input.spaceId}`
    let agentFilter = reader``
    if (input.scope === SESSION_LIST_SCOPE.primary)
      agentFilter = reader`AND s.session_type = 'chat'
      AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL`
    else if (input.scope === SESSION_LIST_SCOPE.agent)
      agentFilter = reader`AND s.session_type = 'agent'`
    const liveFilter =
      input.live === true ? reader`AND latest_run.status IN ${activeRunStatusList}` : reader``
    const sessions =
      input.live === true
        ? reader`(SELECT DISTINCT live_run.session_id FROM chat_runs AS live_run
            WHERE live_run.status IN ${activeRunStatusList}) AS live
          CROSS JOIN sessions AS s ON s.session_id = live.session_id`
        : reader`sessions AS s`
    const parentFilter =
      input.parentSessionIds === undefined || input.parentSessionIds.length === 0
        ? reader``
        : reader`AND s.parent_session_id IN ${reader.in(input.parentSessionIds)}`
    const archivedFilter =
      input.includeArchived === true ? reader`1 = 1` : reader`s.archived_at IS NULL`
    const refFilter =
      input.sessionRef === undefined ? reader`` : reader`AND s.public_ref = ${input.sessionRef}`
    const sessionIdFilter =
      input.sessionIds === undefined || input.sessionIds.length === 0
        ? reader``
        : reader`AND s.session_id IN ${reader.in(input.sessionIds)}`
    const orderTimestamp =
      sort === SESSION_LIST_SORT.accessed
        ? reader`COALESCE(s.last_accessed_at, s.last_activity)`
        : reader`s.last_activity`
    const cursorFilter =
      input.cursor === undefined
        ? reader``
        : reader`AND (
          ${orderTimestamp} < ${input.cursor.at}
          OR (${orderTimestamp} = ${input.cursor.at} AND s.session_id < ${input.cursor.sessionId})
        )`
    const ownCards = reader`source.session_id = s.session_id`
    const rows = yield* reader<SessionListRow>`
      SELECT s.session_id, s.public_ref, s.started_at, s.last_activity,
             s.last_accessed_at, s.name,
             s.visible_message_count AS message_count, s.space_id, s.chat_model,
             s.session_type, s.origin_automation_id, s.parent_session_id,
             s.parent_run_id, s.parent_tool_call_id, s.parent_message_id,
             s.has_unread, s.archived_at,
             (SELECT name FROM spaces WHERE space_id = s.space_id) AS space_name,
             COALESCE(${journalHeadSequenceSql(reader, reader.literal("s.session_id"))}, 0) AS latest_event_seq,
             COALESCE((
               SELECT checkpoint_seq FROM session_event_checkpoints
               WHERE session_id = s.session_id
             ), 0) AS checkpoint_seq,
             latest_run.run_id AS run_id,
             json_extract(latest_run.metadata_json, '$.turn_id') AS run_turn_id,
             latest_run.status AS run_status,
             latest_run.error_code AS run_error_code,
             latest_run.stop_reason AS run_stop_reason,
             (
               SELECT COUNT(*) FROM (${pendingDecisionCards(reader, ownCards)}) AS pending_approval
             WHERE COALESCE(
                 json_extract(pending_approval.payload_json, '$.approval_data._tag'),
                 ''
               ) != 'ConnectionRequired'
             ) AS pending_approvals_count,
             (
               SELECT COUNT(*) FROM (${pendingDecisionCards(reader, ownCards)}) AS pending_connection
               WHERE json_extract(
                   pending_connection.payload_json,
                   '$.approval_data._tag'
                 ) = 'ConnectionRequired'
             ) AS pending_connections_count,
             json_extract(s.metadata, '$.triage') AS triage_json,
             json_extract(s.metadata, '$.fork') AS fork_json,
             json_object('fork_origin', json_extract(s.metadata, '$.fork_origin'),
               'fork_of', json_extract(s.metadata, '$.fork_of')) AS fork_metadata_json,
             json_extract(s.metadata, '$.thread.source_session_id') AS thread_source_id,
             (SELECT source.public_ref FROM sessions AS source
               WHERE source.session_id = json_extract(s.metadata, '$.thread.source_session_id')
             ) AS thread_source_ref,
             (SELECT summary FROM chat_summaries WHERE session_id = s.session_id) AS summary,
             CASE WHEN s.session_type = 'agent' AND json_extract(s.metadata, '$.agent.mode') = 'code'
               THEN json_extract(s.metadata, '$.agent.workspace.cwd') END AS agent_workspace,
             ${reader.literal(sessionOriginColumns)}
      FROM ${sessions}
      LEFT JOIN chat_runs AS latest_run
        ON latest_run.run_id = (${reader.literal(latestSessionRunQuery)})
      WHERE ${archivedFilter}
        ${spaceFilter}
        ${agentFilter}
        ${liveFilter}
        ${parentFilter}
        ${sessionIdFilter}
        ${refFilter}
        ${cursorFilter}
      ORDER BY ${orderTimestamp} DESC, s.session_id DESC
      LIMIT ${limit} OFFSET ${offset}
    `.pipe(
      Effect.mapError((cause) =>
        storeError("list", "storage", "Could not list sessions", undefined, cause)
      )
    )
    const presentations = yield* sessionPresentations(
      reader,
      rows.map((row) => row.session_id)
    ).pipe(
      Effect.mapError((cause) =>
        storeError("list", "storage", "Could not classify Sessions", undefined, cause)
      )
    )
    return yield* Effect.forEach(rows, (row) => {
      const presentation = presentations.get(row.session_id)
      return presentation === undefined
        ? storeError("list", "storage", "Session presentation is missing", row.session_id)
        : listItem(row, presentation).pipe(
            Effect.map((item) => ({
              ...item,
              ...(item.activeRun === undefined
                ? {}
                : {
                    currentActivity: chatEvents.currentActivity(
                      item.sessionId,
                      item.activeRun.runId
                    )
                  })
            }))
          )
    })
  })

  const listArchived = Effect.fn("SqliteSessionStore.listArchived")(function* () {
    const rows = yield* reader<ArchivedSessionRow>`
      SELECT session_id, public_ref, started_at, last_activity, last_accessed_at,
             name, archived_at, visible_message_count AS message_count,
             space_id, chat_model, session_type, origin_automation_id,
             parent_session_id, parent_run_id, parent_tool_call_id,
             parent_message_id,
             ${reader.literal(parentTurnIdQuery("sessions"))} AS parent_turn_id,
             (SELECT message.search_text FROM session_messages AS message
              WHERE message.session_id = sessions.session_id
                AND message.role IN (${ROLE.user}, ${ROLE.interaction})
                AND TRIM(COALESCE(message.search_text, '')) <> ''
              ORDER BY message.seq LIMIT 1) AS first_text
      FROM sessions
      WHERE archived_at IS NOT NULL
      ORDER BY archived_at DESC, session_id DESC
    `.pipe(
      Effect.mapError((cause) =>
        storeError("list_archived", "storage", "Could not list archived sessions", undefined, cause)
      )
    )
    return yield* Effect.forEach(rows, archivedListItem)
  })

  return { list, listArchived }
}

const makeSessionContinue = ({
  writer,
  sessionEvents,
  chatEvents
}: Pick<PersistenceDeps, "writer" | "sessionEvents" | "chatEvents">) => {
  const sql = writer.sql
  const continueRun = Effect.fn("SqliteSessionStore.continueRun")(function* (sessionId: string) {
    const validSessionId = yield* Schema.decodeUnknownEffect(sessionIdSchema)(sessionId).pipe(
      Effect.mapError((cause) =>
        storeError("continue", "invalid", "Session id must not be empty", sessionId, cause)
      )
    )
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const rows = yield* sql<{
            readonly copy: number
            readonly automation_name: string | null
            readonly space_id: string | null
          }>`
            SELECT
              (s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
                AND COALESCE(json_type(s.metadata, '$.fork_origin'),
                  json_type(s.metadata, '$.fork_of')) IS NOT NULL
                AND ${userAutomationSql("automation")}) AS copy,
              automation.name AS automation_name, s.space_id
            FROM sessions AS s
            LEFT JOIN scheduled_tasks AS automation ON automation.task_id = s.origin_automation_id
            WHERE s.session_id = ${validSessionId} AND s.archived_at IS NULL`
          const row = rows[0]
          if (row === undefined) return false
          if (row.copy !== 1) {
            return yield* storeError(
              "continue",
              "conflict",
              "Only the copy an Automation run worked in can continue as a chat",
              validSessionId
            )
          }
          if (yield* subtreeWorking(sql, validSessionId)) {
            return yield* storeError(
              "continue",
              "conflict",
              "Wait for the run to finish, or stop it, before continuing it in a chat",
              validSessionId
            )
          }
          const stored = yield* sql<{ readonly message_id: string; readonly message_json: string }>`
            SELECT message_id, message_json FROM session_messages
            WHERE session_id = ${validSessionId}
              AND json_type(message_json, '$.forked_from') IS NOT NULL`
          for (const message of stored) {
            const { forked_from: _source, ...own } = yield* decodeJson(
              StoredMessageEnvelopeSchema,
              message.message_json
            )
            yield* sql`UPDATE session_messages
              SET message_json = ${yield* encodeJson(StoredMessageEnvelopeSchema, own)},
                search_text = ${transcriptSearchText(own)}, author = ${messageAuthor(own)}
              WHERE session_id = ${validSessionId} AND message_id = ${message.message_id}`
          }
          const projection = yield* loadActiveContext(sql, validSessionId)
          yield* startCaptureAfterCopies(sql, validSessionId)
          yield* sql`UPDATE sessions
            SET parent_session_id = NULL, parent_message_id = NULL, origin_automation_id = NULL,
              space_id = ${yield* ownerChatSpace(sql, row.space_id)},
              name = COALESCE(name, ${row.automation_name}),
              visible_message_count = ${visibleMessageCount(projection)},
              last_activity = ${DateTime.formatIso(yield* DateTime.now)}
            WHERE session_id = ${validSessionId}`
          yield* descendantsFollowRoot(sql, validSessionId)
          yield* chatEvents.appendInTransaction({
            sessionId: validSessionId,
            events: [{ event: { type: "transcript_changed" } satisfies ChatProjectionEvent }]
          })
          yield* sessionEvents.appendInTransaction("session_created", validSessionId)
          return true
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SessionStoreError
            ? cause
            : storeError(
                "continue",
                "storage",
                "Could not continue the run in a chat",
                validSessionId,
                cause
              )
        )
      )
  })
  return { continueRun }
}

const makeSessionBranch = ({ writer }: Pick<PersistenceDeps, "writer">) => {
  const sql = writer.sql
  const branch = makeBranchCreation(writer)
  const completeBranchPreparation = Effect.fn("SqliteSessionStore.completeBranchPreparation")(
    function* (input: { readonly childSessionId: string }) {
      const updated = yield* writer
        .transact(
          writer.sql`UPDATE session_fork_requests SET state = 'ready'
        WHERE child_session_id = ${input.childSessionId} AND state = 'preparing'
        RETURNING child_session_id`
        )
        .pipe(
          Effect.mapError((cause) =>
            storeError(
              "branch",
              "storage",
              "Could not complete fork preparation",
              input.childSessionId,
              cause
            )
          )
        )
      if (updated.length > 0) return true
      const existing = yield* writer.sql<{ readonly ready: number }>`SELECT state = 'ready' AS ready
        FROM session_fork_requests WHERE child_session_id = ${input.childSessionId}`.pipe(
        Effect.mapError((cause) =>
          storeError(
            "branch",
            "storage",
            "Could not inspect fork preparation",
            input.childSessionId,
            cause
          )
        )
      )
      return existing[0]?.ready === 1
    }
  )

  const preparingForks = Effect.fn("SqliteSessionStore.preparingForks")(function* (input?: {
    readonly childSessionId?: string
  }) {
    const childSessionId = input?.childSessionId ?? null
    const rows = yield* sql<{
      readonly child_session_id: string
      readonly source_session_id: string
      readonly owner_content: number
    }>`SELECT fork.child_session_id, fork.source_session_id, (
        EXISTS (SELECT 1 FROM chat_runs WHERE session_id = fork.child_session_id)
        OR EXISTS (SELECT 1 FROM session_queued_messages WHERE session_id = fork.child_session_id)
        OR EXISTS (
          SELECT 1 FROM session_revisions AS made
          JOIN session_revisions AS later
            ON later.session_id = made.session_id AND later.version > made.version
          WHERE made.session_id = fork.child_session_id AND made.kind = 'created'
            AND later.kind = 'changed'
            AND (json_extract(later.state_json, '$.name') IS NOT json_extract(made.state_json, '$.name')
              OR json_extract(later.state_json, '$.space_id') IS NOT json_extract(made.state_json, '$.space_id')
              OR json_extract(later.state_json, '$.archived_at') IS NOT json_extract(made.state_json, '$.archived_at'))
        )
        OR EXISTS (
          SELECT 1 FROM session_messages AS own
          WHERE own.session_id = fork.child_session_id AND own.role IN (${ROLE.user}, ${ROLE.interaction})
            AND NOT EXISTS (
              SELECT 1 FROM session_messages AS copied
              WHERE copied.session_id = fork.source_session_id AND copied.message_id = own.message_id
            )
        )
      ) AS owner_content
      FROM session_fork_requests AS fork
      WHERE fork.state = 'preparing'
        AND (${childSessionId} IS NULL OR fork.child_session_id = ${childSessionId})
      ORDER BY fork.child_session_id`.pipe(
      Effect.mapError((cause) =>
        storeError(
          "branch",
          "storage",
          "Could not list preparing forks",
          childSessionId ?? undefined,
          cause
        )
      )
    )
    return rows.map((row) => ({
      childSessionId: row.child_session_id,
      sourceSessionId: row.source_session_id,
      hasOwnerContent: row.owner_content === 1
    }))
  })

  return { branch, completeBranchPreparation, preparingForks }
}

const makeSessionTriageRecords = ({ writer }: Pick<PersistenceDeps, "writer">) => {
  const sql = writer.sql
  const failure = (sessionId: string, message: string) => (cause: unknown) =>
    cause instanceof SessionStoreError
      ? cause
      : storeError("triage", "storage", message, sessionId, cause)

  const saveTriage = Effect.fn("SqliteSessionStore.saveTriage")(function* (
    sessionId: string,
    triage: StoredTriage
  ) {
    const validSessionId = yield* Schema.decodeUnknownEffect(sessionIdSchema)(sessionId).pipe(
      Effect.mapError((cause) =>
        storeError("triage", "invalid", "Session id must not be empty", sessionId, cause)
      )
    )
    const text = yield* encodeJsonWith(StoredTriageSchema, triage, (cause) =>
      storeError("triage", "invalid", "Triage decision cannot be stored", validSessionId, cause)
    )
    const updated = yield* writer
      .transact(
        sql<{ readonly session_id: string }>`
      UPDATE sessions SET metadata = json_set(COALESCE(metadata, '{}'), '$.triage', json(${text}))
      WHERE session_id = ${validSessionId} AND archived_at IS NULL
      RETURNING session_id
    `
      )
      .pipe(Effect.mapError(failure(validSessionId, "Could not store the triage decision")))
    return updated.length > 0
  })

  const adoptSpaceConversation = Effect.fn("SqliteSessionStore.adoptSpaceConversation")(function* (
    spaceId: string,
    sessionId: string
  ) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const existing = yield* sql<{ readonly session_id: string }>`
        SELECT session_id FROM space_conversations WHERE space_id = ${spaceId}
      `
          if (existing.length > 0) {
            return yield* storeError(
              "triage",
              "conflict",
              "This Space already has its conversation",
              sessionId
            )
          }
          yield* sql`INSERT INTO space_conversations (space_id, session_id) VALUES (${spaceId}, ${sessionId})`
        })
      )
      .pipe(
        Effect.mapError(failure(sessionId, "Could not make this Chat the Space's conversation"))
      )
  })

  const releaseSpaceConversation = Effect.fn("SqliteSessionStore.releaseSpaceConversation")(
    function* (spaceId: string, sessionId: string) {
      yield* writer
        .transact(
          sql`
      DELETE FROM space_conversations WHERE space_id = ${spaceId} AND session_id = ${sessionId}
    `
        )
        .pipe(Effect.mapError(failure(sessionId, "Could not release the Space's conversation")))
    }
  )

  return { saveTriage, adoptSpaceConversation, releaseSpaceConversation }
}

const makeSessionCaptureRecords = ({ writer }: Pick<PersistenceDeps, "writer">) => {
  const sql = writer.sql
  const saveCaptureForward = Effect.fn("SqliteSessionStore.saveCaptureForward")(function* (
    sessionId: string,
    forwarded: CaptureForward
  ) {
    const validSessionId = yield* Schema.decodeUnknownEffect(sessionIdSchema)(sessionId).pipe(
      Effect.mapError((cause) =>
        storeError("capture", "invalid", "Session id must not be empty", sessionId, cause)
      )
    )
    const text = yield* encodeJsonWith(CaptureForwardSchema, forwarded, (cause) =>
      storeError("capture", "invalid", "Capture forward cannot be stored", validSessionId, cause)
    )
    const updated = yield* writer
      .transact(
        sql<{ readonly session_id: string }>`
      UPDATE sessions SET metadata = json_set(metadata, '$.capture.forwarded', json(${text}))
      WHERE session_id = ${validSessionId} AND archived_at IS NULL
        AND json_type(metadata, '$.capture') = 'object'
      RETURNING session_id
    `
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SessionStoreError
            ? cause
            : storeError(
                "capture",
                "storage",
                "Could not store the capture forward",
                validSessionId,
                cause
              )
        )
      )
    return updated.length > 0
  })
  return { saveCaptureForward }
}

export const makeSessionStore = (
  deps: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents" | "reader">
): SessionStore["Service"] =>
  SessionStore.of({
    history: recordedHistoryReader(deps, "session"),
    ensureSpaceConversation: makeEnsureSpaceConversation(deps),
    ...makeSessionListing(deps),
    ...makeSessionLifecycle(deps),
    ...makeSessionBranch(deps),
    ...makeSessionArchive(deps),
    ...makeSessionContinue(deps),
    ...makeSessionContext(deps),
    ...makeSessionTriageRecords(deps),
    ...makeSessionCaptureRecords(deps),
    ...makeSessionOnboarding(deps)
  })
