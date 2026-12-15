import type { ChatProjectionEvent, SessionPresentation } from "@arden-hq/protocol"
import { DateTime, Effect, Schema } from "effect"
import {
  IsoDateTimeStringSchema,
  RuntimeRunStatusSchema,
  SessionTypeSchema
} from "@arden-hq/protocol/effect/common"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { ServiceTierSchema } from "@arden-hq/protocol/models"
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
  preserveSessionError,
  requireSessionId,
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
  type StoredSession
} from "../sessions/store.js"
import { CaptureForwardSchema } from "../sessions/capture.js"
import { StoredTriageSchema } from "../sessions/triage.js"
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
    Schema.Struct({ at: Schema.String, sessionId: Schema.NonEmptyString })
  ),
  sessionRef: Schema.optionalKey(Schema.NonEmptyString),
  includeArchived: Schema.optionalKey(Schema.Boolean),
  after: Schema.optionalKey(Schema.NonEmptyString),
  before: Schema.optionalKey(Schema.NonEmptyString),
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
  service_tier: Schema.NullOr(ServiceTierSchema),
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
  triage_json: nullableText,
  fork_json: nullableText,
  fork_metadata_json: Schema.String,
  thread_source_id: nullableText,
  thread_source_ref: nullableText,
  summary: nullableText,
  origin: Schema.NullOr(Schema.Literals(["capture", "onboarding", "aside"])),
  parent_step_tool_call_id: nullableText
})

const ArchivedSessionRowSchema = Schema.Struct({
  ...storedSessionColumns,
  session_type: SessionTypeSchema,
  archived_at: IsoDateTimeStringSchema,
  first_text: nullableText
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
  serviceTier: row.service_tier ?? undefined,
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
  const corrupt = (message: string) => (cause?: unknown) =>
    storeError("list", "storage", message, raw.session_id, cause)
  const row = yield* Schema.decodeUnknownEffect(SessionListRowSchema)(raw).pipe(
    Effect.mapError(corrupt("Stored session list row is corrupt"))
  )
  if (row.run_id !== null && !row.run_turn_id)
    return yield* corrupt("Stored Chat run has no durable turn id")()
  const triage =
    row.triage_json === null
      ? undefined
      : yield* decodeJsonWith(
          StoredTriageSchema,
          row.triage_json,
          corrupt("Stored triage decision is corrupt")
        )
  const fork =
    row.fork_json === null
      ? undefined
      : yield* decodeJsonWith(
          StoredForkSchema,
          row.fork_json,
          corrupt("Stored fork origin is corrupt")
        )
  const forkMetadata = yield* decodeJsonWith(
    JsonObjectSchema,
    row.fork_metadata_json,
    corrupt("Stored session metadata is corrupt")
  )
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
    forkOrigin: sessionForkOriginFromMetadata(forkMetadata),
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
    let agentFilter = reader``
    if (input.scope === SESSION_LIST_SCOPE.primary)
      agentFilter = reader`AND s.session_type = 'chat' AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL`
    else if (input.scope === SESSION_LIST_SCOPE.agent)
      agentFilter = reader`AND s.session_type = 'agent'`
    const sessions =
      input.live === true
        ? reader`(SELECT DISTINCT live_run.session_id FROM chat_runs AS live_run
            WHERE live_run.status IN ${activeRunStatusList}) AS live
          CROSS JOIN sessions AS s ON s.session_id = live.session_id`
        : reader`sessions AS s`
    const orderTimestamp =
      (input.sort ?? "activity") === SESSION_LIST_SORT.accessed
        ? reader`COALESCE(s.last_accessed_at, s.last_activity)`
        : reader`s.last_activity`
    const ownCards = reader`source.session_id = s.session_id`
    const rows = yield* reader<SessionListRow>`
      SELECT s.session_id, s.public_ref, s.started_at, s.last_activity,
             s.last_accessed_at, s.name,
             s.visible_message_count AS message_count, s.space_id, s.chat_model, s.service_tier,
             s.session_type, s.origin_automation_id, s.parent_session_id,
             s.parent_run_id, s.parent_tool_call_id, s.parent_message_id,
             s.has_unread, s.archived_at,
             (SELECT name FROM spaces WHERE space_id = s.space_id) AS space_name,
             COALESCE(${journalHeadSequenceSql(reader, reader.literal("s.session_id"))}, 0) AS latest_event_seq,
             COALESCE((SELECT checkpoint_seq FROM session_event_checkpoints WHERE session_id = s.session_id), 0) AS checkpoint_seq,
             latest_run.run_id AS run_id,
             json_extract(latest_run.metadata_json, '$.turn_id') AS run_turn_id,
             latest_run.status AS run_status,
             latest_run.error_code AS run_error_code,
             latest_run.stop_reason AS run_stop_reason,
             (SELECT COUNT(*) FROM (${pendingDecisionCards(reader, ownCards)}) AS pending_approval
              WHERE COALESCE(json_extract(pending_approval.payload_json, '$.approval_data._tag'), '') != 'ConnectionRequired'
             ) AS pending_approvals_count,
             (SELECT COUNT(*) FROM (${pendingDecisionCards(reader, ownCards)}) AS pending_connection
              WHERE json_extract(pending_connection.payload_json, '$.approval_data._tag') = 'ConnectionRequired'
             ) AS pending_connections_count,
             json_extract(s.metadata, '$.triage') AS triage_json,
             json_extract(s.metadata, '$.fork') AS fork_json,
             json_object('fork_origin', json_extract(s.metadata, '$.fork_origin')) AS fork_metadata_json,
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
      WHERE ${input.includeArchived === true ? reader`1 = 1` : reader`s.archived_at IS NULL`}
        ${input.spaceId === undefined ? reader`` : reader`AND s.space_id = ${input.spaceId}`}
        ${agentFilter}
        ${input.live === true ? reader`AND latest_run.status IN ${activeRunStatusList}` : reader``}
        ${input.parentSessionIds?.length ? reader`AND s.parent_session_id IN ${reader.in(input.parentSessionIds)}` : reader``}
        ${input.sessionIds?.length ? reader`AND s.session_id IN ${reader.in(input.sessionIds)}` : reader``}
        ${input.sessionRef === undefined ? reader`` : reader`AND s.public_ref = ${input.sessionRef}`}
        ${input.after === undefined ? reader`` : reader`AND julianday(s.last_activity) >= julianday(${input.after})`}
        ${input.before === undefined ? reader`` : reader`AND julianday(s.last_activity) <= julianday(${input.before})`}
        ${
          input.cursor === undefined
            ? reader``
            : reader`AND (${orderTimestamp} < ${input.cursor.at}
              OR (${orderTimestamp} = ${input.cursor.at} AND s.session_id < ${input.cursor.sessionId}))`
        }
      ORDER BY ${orderTimestamp} DESC, s.session_id DESC
      LIMIT ${input.limit ?? 100} OFFSET ${input.offset ?? 0}`.pipe(
      Effect.mapError(preserveSessionError("list", "Could not list sessions"))
    )
    const presentations = yield* sessionPresentations(
      reader,
      rows.map((row) => row.session_id)
    ).pipe(Effect.mapError(preserveSessionError("list", "Could not classify Sessions")))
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
             name, archived_at,
             CASE WHEN visible_message_count > 0 THEN visible_message_count
               ELSE (SELECT COUNT(*) FROM session_messages AS message
                 WHERE message.session_id = sessions.session_id
                   AND message.role NOT IN (${ROLE.system}, ${ROLE.developer}, ${ROLE.handoff})
                   AND json_type(message.message_json, '$.forked_from') IS NOT 'text')
             END AS message_count,
             space_id, chat_model, service_tier, session_type, origin_automation_id,
             parent_session_id, parent_run_id, parent_tool_call_id, parent_message_id,
             ${reader.literal(parentTurnIdQuery("sessions"))} AS parent_turn_id,
             (SELECT message.search_text FROM session_messages AS message
              WHERE message.session_id = sessions.session_id
                AND message.role IN (${ROLE.user}, ${ROLE.interaction})
                AND TRIM(COALESCE(message.search_text, '')) <> ''
              ORDER BY message.seq LIMIT 1) AS first_text
      FROM sessions WHERE archived_at IS NOT NULL
      ORDER BY archived_at DESC, session_id DESC`.pipe(
      Effect.mapError(preserveSessionError("list_archived", "Could not list archived sessions"))
    )
    return yield* Effect.forEach(rows, archivedListItem)
  })

  return { list, listArchived }
}

const makeSessionContinue = ({
  writer,
  sessionEvents,
  chatEvents
}: Pick<PersistenceDeps, "writer" | "sessionEvents" | "chatEvents">) => ({
  continueRun: Effect.fn("SqliteSessionStore.continueRun")(function* (sessionId: string) {
    const sql = writer.sql
    const validSessionId = yield* requireSessionId(sessionId, "continue")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const row = (yield* sql<{
            readonly copy: number
            readonly automation_name: string | null
            readonly space_id: string | null
          }>`
            SELECT
              (s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
                AND json_type(s.metadata, '$.fork_origin') IS NOT NULL
                AND ${userAutomationSql("automation")}) AS copy,
              automation.name AS automation_name, s.space_id
            FROM sessions AS s
            LEFT JOIN scheduled_tasks AS automation ON automation.task_id = s.origin_automation_id
            WHERE s.session_id = ${validSessionId} AND s.archived_at IS NULL`)[0]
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
        Effect.mapError(
          preserveSessionError("continue", "Could not continue the run in a chat", validSessionId)
        )
      )
  })
})

const makeSessionBranch = ({ writer }: Pick<PersistenceDeps, "writer">) => {
  const sql = writer.sql
  const branch = makeBranchCreation(writer)
  const completeBranchPreparation = Effect.fn("SqliteSessionStore.completeBranchPreparation")(
    function* (input: { readonly childSessionId: string }) {
      const updated = yield* writer
        .transact(
          sql`UPDATE session_fork_requests SET state = 'ready'
            WHERE child_session_id = ${input.childSessionId} AND state = 'preparing'
            RETURNING child_session_id`
        )
        .pipe(
          Effect.mapError(
            preserveSessionError(
              "branch",
              "Could not complete fork preparation",
              input.childSessionId
            )
          )
        )
      if (updated.length > 0) return true
      const existing = yield* sql<{ readonly ready: number }>`SELECT state = 'ready' AS ready
        FROM session_fork_requests WHERE child_session_id = ${input.childSessionId}`.pipe(
        Effect.mapError(
          preserveSessionError("branch", "Could not inspect fork preparation", input.childSessionId)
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
              WHERE copied.session_id = fork.source_session_id AND copied.message_id = own.message_id)
        )
      ) AS owner_content
      FROM session_fork_requests AS fork
      WHERE fork.state = 'preparing'
        AND (${childSessionId} IS NULL OR fork.child_session_id = ${childSessionId})
      ORDER BY fork.child_session_id`.pipe(
      Effect.mapError(
        preserveSessionError(
          "branch",
          "Could not list preparing forks",
          childSessionId ?? undefined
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

const makeSessionMetadataRecords = ({ writer }: Pick<PersistenceDeps, "writer">) => {
  const sql = writer.sql
  const saveJsonField = <S extends Schema.Top>(
    operation: "triage" | "capture",
    schema: S,
    invalidMessage: string,
    storageMessage: string,
    write: (
      sessionId: string,
      text: string
    ) => Effect.Effect<ReadonlyArray<{ readonly session_id: string }>, unknown>
  ) =>
    Effect.fn(`SqliteSessionStore.save_${operation}`)(function* (
      sessionId: string,
      value: S["Type"]
    ) {
      const validSessionId = yield* requireSessionId(sessionId, operation)
      const text = yield* encodeJsonWith(schema, value, (cause) =>
        storeError(operation, "invalid", invalidMessage, validSessionId, cause)
      )
      const updated = yield* writer
        .transact(write(validSessionId, text))
        .pipe(Effect.mapError(preserveSessionError(operation, storageMessage, validSessionId)))
      return updated.length > 0
    })

  const saveTriage = saveJsonField(
    "triage",
    StoredTriageSchema,
    "Triage decision cannot be stored",
    "Could not store the triage decision",
    (id, text) => sql<{ readonly session_id: string }>`
      UPDATE sessions SET metadata = json_set(COALESCE(metadata, '{}'), '$.triage', json(${text}))
      WHERE session_id = ${id} AND archived_at IS NULL RETURNING session_id`
  )

  const saveCaptureForward = saveJsonField(
    "capture",
    CaptureForwardSchema,
    "Capture forward cannot be stored",
    "Could not store the capture forward",
    (id, text) => sql<{ readonly session_id: string }>`
      UPDATE sessions SET metadata = json_set(metadata, '$.capture.forwarded', json(${text}))
      WHERE session_id = ${id} AND archived_at IS NULL AND json_type(metadata, '$.capture') = 'object'
      RETURNING session_id`
  )

  const adoptSpaceConversation = Effect.fn("SqliteSessionStore.adoptSpaceConversation")(function* (
    spaceId: string,
    sessionId: string
  ) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const existing = yield* sql<{ readonly session_id: string }>`
            SELECT session_id FROM space_conversations WHERE space_id = ${spaceId}`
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
        Effect.mapError(
          preserveSessionError(
            "triage",
            "Could not make this Chat the Space's conversation",
            sessionId
          )
        )
      )
  })

  const releaseSpaceConversation = Effect.fn("SqliteSessionStore.releaseSpaceConversation")(
    function* (spaceId: string, sessionId: string) {
      yield* writer
        .transact(
          sql`DELETE FROM space_conversations WHERE space_id = ${spaceId} AND session_id = ${sessionId}`
        )
        .pipe(
          Effect.mapError(
            preserveSessionError("triage", "Could not release the Space's conversation", sessionId)
          )
        )
    }
  )

  return { saveTriage, adoptSpaceConversation, releaseSpaceConversation, saveCaptureForward }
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
    ...makeSessionMetadataRecords(deps),
    ...makeSessionOnboarding(deps)
  })
