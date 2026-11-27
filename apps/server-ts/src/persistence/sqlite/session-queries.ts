import type { ChatActionRetirementSource } from "@arden-hq/protocol/proposals"
import type { SqlClient } from "effect/unstable/sql"
import {
  BROWSER_SCOPE,
  type BrowserScope,
  type BrowserScopeInput
} from "@arden-hq/protocol/browser-scope"
import { CHANGE_ENTRY_OUTCOME } from "@arden-hq/protocol/chat"
import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import { Effect, Option, Predicate, Schema } from "effect"
import { cutText } from "@arden-hq/std/text"
import { engineOrderedJson } from "@arden-hq/std/json"
import { isImageMediaType, ROLE } from "@arden-hq/std/message-vocabulary"
import { journalHeadSequenceSql } from "@arden-hq/journal/effect"
import { sha256Hex } from "@arden-hq/std/hash"

import type { JobPurpose } from "../job-classification.js"
import type { PersistenceDeps } from "./deps.js"
import type { SessionToolEvidenceInput } from "../sessions/tool-evidence.js"
import {
  ActiveSessionSnapshotSchema,
  AgentChildReferenceSchema,
  SessionHistoryHeaderSchema,
  type SessionNameImage
} from "../sessions/model.js"
import { JsonObjectSchema } from "../json.js"
import { ActiveContextError, loadActiveContext, OptionalInputTokens } from "./session-rows.js"
import { SESSION_LIFECYCLE_STREAM_ID } from "../sessions/events.js"
import {
  SessionDataCorruptionError,
  SessionQueries,
  SessionQueryError
} from "../sessions/queries.js"
import { activeRunStatusList, TOOL_STATUS } from "./status-sets.js"
import { decodeJson } from "./json.js"
import { fullResultJson, PersistedToolResultSchema } from "./tool-rows.js"
import {
  isWrittenByPerson,
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema
} from "../transcript/model.js"
import { keyMessageJson } from "./chat-transcript.js"
import { mutationOperationId, readMutationReceipt } from "../tools/mutation-receipt.js"
import { readCapture } from "../sessions/capture.js"
import { sessionBlockingWorkPredicate } from "./session-archive.js"
import { sessionForkOriginFromMetadata } from "../sessions/fork-origin.js"

interface ChatToolEvidenceRow {
  readonly cursor: number
  readonly session_id: string
  readonly turn_id: string | null
  readonly run_id: string
  readonly tool_call_id: string
  readonly tool_name: string
  readonly arguments_json: string
  readonly result_json: string | null
  readonly changes_state: number
  readonly status: string
  readonly effect: string | null
  readonly started_at: string
  readonly ended_at: string | null
}

const readSessionToolEvidence = Effect.fn("Session.toolEvidence")(function* (
  sql: SqlClient.SqlClient,
  input: SessionToolEvidenceInput
) {
  const limit = Math.max(1, Math.min(50, Math.trunc(input.limit)))
  const offset = Math.max(0, Math.trunc(input.contentOffset ?? 0))
  const maxChars = Math.max(1, Math.trunc(input.contentChars ?? 400))
  const rows = yield* sql<ChatToolEvidenceRow>`SELECT call.rowid AS cursor, call.*,
    json_extract(run.metadata_json, '$.turn_id') AS turn_id
    FROM tool_calls AS call JOIN chat_runs AS run
      ON run.run_id = call.run_id AND run.session_id = call.session_id
    WHERE call.session_id = ${input.sessionId}
      AND (${input.turnId ?? null} IS NULL OR json_extract(run.metadata_json, '$.turn_id') = ${input.turnId ?? null})
      AND call.rowid < ${input.before ?? Number.MAX_SAFE_INTEGER}
    ORDER BY call.rowid DESC LIMIT ${limit + 1}`
  const items = yield* Effect.forEach(
    rows.slice(0, limit),
    Effect.fn("Session.toolEvidenceItem")(function* (row: ChatToolEvidenceRow) {
      const evidence = yield* decodeChatToolEvidence(row)
      const payload = engineOrderedJson({ arguments: evidence.arguments, result: evidence.result })
      return {
        cursor: row.cursor,
        turn_id: row.turn_id,
        tool_call_id: row.tool_call_id,
        tool_name: row.tool_name,
        status: row.status,
        changes_state: row.changes_state === 1,
        source: evidence.source,
        payload: {
          text: payload.slice(offset, offset + maxChars),
          total_chars: payload.length,
          next_offset: offset + maxChars < payload.length ? offset + maxChars : undefined
        }
      }
    })
  )
  return { items, next_before: rows.length > limit ? items.at(-1)?.cursor : undefined }
})

const decodeChatToolEvidence = Effect.fn("Chat.decodeToolEvidence")(function* (
  row: ChatToolEvidenceRow
) {
  const arguments_ = yield* decodeJson(JsonObjectSchema, row.arguments_json).pipe(
    Effect.orElseSucceed(() => row.arguments_json)
  )
  const resultJson =
    row.result_json === null
      ? null
      : yield* fullResultJson(row.result_json).pipe(Effect.orElseSucceed(() => row.result_json))
  const rawResult =
    resultJson === null
      ? null
      : yield* decodeJson(Schema.Json, resultJson).pipe(Effect.orElseSucceed(() => resultJson))
  let result: unknown = rawResult
  if (
    Predicate.isObject(rawResult) &&
    Predicate.isObject(rawResult.data) &&
    !Array.isArray(rawResult.data)
  ) {
    const { approval: _approval, ...data } = rawResult.data
    result = { ...Object.fromEntries(Object.entries(rawResult)), data }
  }
  const revision = sha256Hex(
    engineOrderedJson({
      session_id: row.session_id,
      turn_id: row.turn_id,
      run_id: row.run_id,
      tool_call_id: row.tool_call_id,
      tool_name: row.tool_name,
      arguments: arguments_,
      result,
      changes_state: row.changes_state,
      status: row.status,
      effect: row.effect,
      started_at: row.started_at,
      ended_at: row.ended_at
    })
  )
  const receipt = readMutationReceipt(Predicate.isObject(result) ? result.host : undefined)
  const operationId = mutationOperationId({ runId: row.run_id, toolCallId: row.tool_call_id })
  const validResult = Option.getOrUndefined(
    Schema.decodeUnknownOption(PersistedToolResultSchema)(result)
  )
  const source: ChatActionRetirementSource | undefined =
    row.status === TOOL_STATUS.completed &&
    row.changes_state === 1 &&
    Predicate.isObject(arguments_) &&
    row.ended_at !== null &&
    row.turn_id !== null &&
    row.turn_id.length > 0 &&
    validResult !== undefined &&
    validResult.is_error !== true &&
    receipt?.outcome === CHANGE_ENTRY_OUTCOME.applied &&
    receipt.operation_id === operationId &&
    receipt.receipt_ref === operationId
      ? {
          kind: "chat_action",
          session_id: row.session_id,
          turn_id: row.turn_id,
          run_id: row.run_id,
          tool_call_id: row.tool_call_id,
          revision
        }
      : undefined
  return { arguments: arguments_, result, revision, receipt, source }
})

interface SessionRow {
  readonly session_id: string
  readonly public_ref: string
  readonly started_at: string
  readonly last_activity: string
  readonly metadata: string | null
  readonly name: string | null
  readonly session_type: string | null
  readonly origin_automation_id: string | null
  readonly parent_session_id: string | null
  readonly parent_run_id: string | null
  readonly parent_tool_call_id: string | null
  readonly parent_message_id: string | null
  readonly space_id: string | null
  readonly space_kind: string | null
  readonly space_conversation: number
  readonly chat_model: string | null
  readonly context_generation: number
  readonly active_message_count: number
}

const corruption = (sessionId: string, message: string, cause?: unknown) =>
  new SessionDataCorruptionError({
    sessionId,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const queryError = (
  operation:
    | "load"
    | "history_header"
    | "agent_children"
    | "name_seed"
    | "space_work_origin"
    | "blocking_work"
    | "session_ref"
    | "tool_evidence"
    | "space_chats"
    | "browser_scope",
  message: string,
  cause?: unknown
): SessionQueryError =>
  new SessionQueryError({
    operation,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export const makeSessionQueries = ({
  reader,
  writer
}: Pick<PersistenceDeps, "reader" | "writer">): SessionQueries["Service"] => {
  const sql = reader
  const snapshot = writer.snapshot
  const find = Effect.fn("SqliteSessionQueries.find")(function* (sessionId?: string) {
    return yield* sessionId === undefined
      ? sql<SessionRow>`
        SELECT session_id, public_ref, started_at, last_activity, metadata, name,
               session_type, origin_automation_id, parent_session_id, parent_run_id,
               parent_tool_call_id, parent_message_id, space_id, chat_model,
               context_generation, active_message_count,
               (SELECT kind FROM spaces WHERE spaces.space_id = sessions.space_id) AS space_kind,
               EXISTS (SELECT 1 FROM space_conversations AS bound
                 WHERE bound.session_id = sessions.session_id) AS space_conversation
        FROM sessions
        WHERE archived_at IS NULL
        ORDER BY last_activity DESC, session_id DESC
        LIMIT 1
      `
      : sql<SessionRow>`
        SELECT session_id, public_ref, started_at, last_activity, metadata, name,
               session_type, origin_automation_id, parent_session_id, parent_run_id,
               parent_tool_call_id, parent_message_id, space_id, chat_model,
               context_generation, active_message_count,
               (SELECT kind FROM spaces WHERE spaces.space_id = sessions.space_id) AS space_kind,
               EXISTS (SELECT 1 FROM space_conversations AS bound
                 WHERE bound.session_id = sessions.session_id) AS space_conversation
        FROM sessions
        WHERE session_id = ${sessionId}
        LIMIT 1
      `
  })

  const headerSnapshot = Effect.fn("SqliteSessionQueries.headerSnapshot")(function* (
    row: SessionRow
  ) {
    const startedAt = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
      row.started_at
    ).pipe(
      Effect.mapError((cause) => corruption(row.session_id, "Session started_at is corrupt", cause))
    )
    const lastActivity = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
      row.last_activity
    ).pipe(
      Effect.mapError((cause) =>
        corruption(row.session_id, "Session last_activity is corrupt", cause)
      )
    )
    const metadata = yield* decodeJson(JsonObjectSchema, row.metadata ?? "{}").pipe(
      Effect.mapError((cause) => corruption(row.session_id, "Session metadata is corrupt", cause))
    )
    const lastInputTokens = yield* Schema.decodeUnknownEffect(OptionalInputTokens)(
      metadata.last_input_tokens ?? null
    ).pipe(
      Effect.mapError((cause) =>
        corruption(row.session_id, "Session metadata.last_input_tokens is corrupt", cause)
      )
    )
    const jobs: ReadonlyArray<{ readonly purpose: JobPurpose }> =
      row.origin_automation_id === null
        ? []
        : yield* sql<{
            readonly purpose: JobPurpose
          }>`SELECT purpose FROM scheduled_tasks
            WHERE task_id = ${row.origin_automation_id}`.pipe(
            Effect.mapError((cause) =>
              corruption(row.session_id, "Session job classification is unavailable", cause)
            )
          )
    const forkOrigin = sessionForkOriginFromMetadata(metadata, row.started_at)
    const header = yield* Schema.decodeUnknownEffect(SessionHistoryHeaderSchema)({
      originJobPurpose: jobs[0]?.purpose ?? null,
      sessionId: row.session_id,
      publicRef: row.public_ref,
      startedAt,
      lastActivity,
      name: row.name,
      sessionType: row.session_type ?? "chat",
      originAutomationId: row.origin_automation_id,
      parentSessionId: row.parent_session_id,
      parentRunId: row.parent_run_id,
      parentToolCallId: row.parent_tool_call_id,
      parentMessageId: row.parent_message_id,
      spaceId: row.space_id,
      spaceKind: row.space_kind,
      spaceConversation: row.space_conversation === 1,
      chatModel: row.chat_model,
      activeMessageCount: row.active_message_count,
      lastInputTokens,
      contextGeneration: row.context_generation,
      ...(forkOrigin === undefined ? {} : { forkOrigin })
    }).pipe(
      Effect.mapError((cause) => corruption(row.session_id, "Session header is corrupt", cause))
    )
    return { header, metadata }
  })

  const messages = (sessionId: string) =>
    loadActiveContext(sql, sessionId).pipe(
      Effect.mapError((cause) =>
        cause instanceof ActiveContextError
          ? corruption(sessionId, cause.message, cause)
          : queryError("load", "Could not load the model context", cause)
      )
    )

  const load = (sessionId?: string) =>
    snapshot(
      Effect.gen(function* () {
        const rows = yield* find(sessionId).pipe(
          Effect.mapError((cause) => queryError("load", "Could not load session", cause))
        )
        const row = rows[0]
        if (row === undefined) return null
        const { header, metadata } = yield* headerSnapshot(row)
        const sessionMessages = yield* messages(row.session_id)
        return yield* Schema.decodeUnknownEffect(ActiveSessionSnapshotSchema)({
          header,
          messages: sessionMessages,
          metadata
        }).pipe(
          Effect.mapError((cause) =>
            corruption(row.session_id, "Session snapshot is corrupt", cause)
          )
        )
      })
    ).pipe(
      Effect.catchTag("SqlError", (cause) =>
        Effect.fail(queryError("load", "Could not load session", cause))
      ),
      Effect.withSpan("SqliteSessionQueries.load")
    )

  const loadHeaderSnapshot = Effect.fn("SqliteSessionQueries.loadHeaderSnapshot")(function* (
    sessionId?: string
  ) {
    const rows = yield* find(sessionId).pipe(
      Effect.mapError((cause) =>
        queryError("history_header", "Could not load session history header", cause)
      )
    )
    const row = rows[0]
    return row === undefined ? null : yield* headerSnapshot(row)
  })

  const loadHistoryHeader = (sessionId?: string) =>
    loadHeaderSnapshot(sessionId).pipe(Effect.map((snapshot) => snapshot?.header ?? null))

  const listDirectAgentChildren = Effect.fn("SqliteSessionQueries.listDirectAgentChildren")(
    function* (sessionId: string) {
      const rows = yield* sql<{
        readonly session_id: string
        readonly public_ref: string
        readonly name: string | null
        readonly purpose: string | null
        readonly parent_run_id: string | null
        readonly parent_tool_call_id: string | null
      }>`
        SELECT child.session_id, child.public_ref, substr(child.name, 1, 120) AS name,
          substr(json_extract(spawn.arguments_json, '$.task'), 1, 241) AS purpose,
          child.parent_run_id, child.parent_tool_call_id
        FROM sessions AS child
        LEFT JOIN tool_calls AS spawn ON spawn.run_id = child.parent_run_id
          AND spawn.tool_call_id = child.parent_tool_call_id AND spawn.tool_name = 'spawn_agent'
        WHERE child.archived_at IS NULL
          AND child.session_type = 'agent'
          AND child.parent_session_id = ${sessionId}
        ORDER BY EXISTS (SELECT 1 FROM chat_runs AS run
          WHERE run.session_id = child.session_id AND run.status IN ${activeRunStatusList}) DESC,
          child.last_activity DESC, child.session_id DESC
        LIMIT 32
      `.pipe(
        Effect.mapError((cause) =>
          queryError("agent_children", "Could not load direct agent children", cause)
        )
      )
      return yield* Schema.decodeUnknownEffect(Schema.Array(AgentChildReferenceSchema))(
        rows.map((row) => ({
          sessionId: row.session_id,
          publicRef: row.public_ref,
          name: row.name,
          purpose: row.purpose === null ? null : cutText(row.purpose, 240),
          parentRunId: row.parent_run_id,
          parentToolCallId: row.parent_tool_call_id
        }))
      ).pipe(
        Effect.mapError((cause) =>
          corruption(sessionId, "Direct agent child identity is corrupt", cause)
        )
      )
    }
  )

  const nameSeed = (envelope: StoredMessageEnvelope) => {
    if (!isWrittenByPerson(envelope)) return null
    const content = envelope.content
    const blocks: ReadonlyArray<Readonly<Record<string, unknown>>> = Array.isArray(content)
      ? content.filter(
          (block): block is Readonly<Record<string, unknown>> =>
            typeof block === "object" && block !== null && !Array.isArray(block)
        )
      : []
    const text =
      typeof content === "string"
        ? content
        : blocks
            .flatMap((block) =>
              block.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string"
                ? [block.text]
                : []
            )
            .join("\n")
    const images = blocks.flatMap((block): ReadonlyArray<SessionNameImage> =>
      block.type === CONTENT_BLOCK_TYPE.image &&
      isImageMediaType(block.media_type) &&
      typeof block.data === "string" &&
      block.data.length > 0
        ? [{ mediaType: block.media_type, data: block.data }]
        : []
    )
    const trimmed = text.trim()
    return trimmed.startsWith("/") || (trimmed.length === 0 && images.length === 0)
      ? null
      : { text, images }
  }

  const loadNameSeed = Effect.fn("SqliteSessionQueries.loadNameSeed")(function* (
    sessionId: string
  ) {
    const decodeCandidate = (value: string) =>
      decodeJson(StoredMessageEnvelopeSchema, value).pipe(
        Effect.mapError((cause) => corruption(sessionId, "Accepted Chat input is corrupt", cause)),
        Effect.map(nameSeed)
      )
    const pageSize = 64
    let offset = 0
    while (true) {
      const rows = yield* sql<{ readonly message_json: string | null }>`
        SELECT ${keyMessageJson(sql, "receipt")} AS message_json
        FROM chat_idempotency_keys AS receipt
        WHERE session_id = ${sessionId}
        ORDER BY created_at ASC, rowid ASC
        LIMIT ${pageSize} OFFSET ${offset}
      `.pipe(
        Effect.mapError((cause) =>
          queryError("name_seed", "Could not load accepted Chat inputs", cause)
        )
      )
      for (const row of rows) {
        if (row.message_json === null) continue
        const candidate = yield* decodeCandidate(row.message_json)
        if (candidate !== null) return candidate
      }
      if (rows.length < pageSize) break
      offset += rows.length
    }

    const legacyRows = yield* sql<{ readonly message_json: string }>`
      SELECT message.message_json
      FROM session_messages AS message
      JOIN sessions AS session ON session.session_id = message.session_id
      WHERE message.session_id = ${sessionId}
        AND message.role IN (${ROLE.user}, ${ROLE.interaction})
        AND message.created_at >= session.started_at
      ORDER BY message.seq ASC
    `.pipe(
      Effect.mapError((cause) =>
        queryError("name_seed", "Could not load legacy Chat inputs", cause)
      )
    )
    for (const row of legacyRows) {
      const candidate = yield* decodeCandidate(row.message_json)
      if (candidate !== null) return candidate
    }
    return null
  })

  const blockingWork = Effect.fn("SqliteSessionQueries.blockingWork")(function* (
    sessionId: string
  ) {
    const rows = yield* sql<{ readonly blocking_work: number }>`
      SELECT ${sessionBlockingWorkPredicate(sql)} AS blocking_work
      FROM sessions AS s
      WHERE s.session_id = ${sessionId}
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        queryError("blocking_work", "Could not load session work state", cause)
      )
    )
    return rows[0]?.blocking_work === 1
  })

  const browserScope = Effect.fn("SqliteSessionQueries.browserScope")(function* (
    input: BrowserScopeInput
  ) {
    return yield* snapshot(
      Effect.gen(function* () {
        let scope: BrowserScope
        if (input.kind === BROWSER_SCOPE.session) {
          const rows = yield* sql<{ readonly space_id: string | null }>`
          SELECT space_id FROM sessions WHERE session_id = ${input.sessionId}
        `
          const row = rows[0]
          if (row === undefined) return undefined
          scope =
            row.space_id === null
              ? { kind: BROWSER_SCOPE.home }
              : { kind: BROWSER_SCOPE.space, spaceId: row.space_id }
        } else {
          scope = input
          if (scope.kind === BROWSER_SCOPE.space) {
            const spaces = yield* sql<{
              readonly space_id: string
            }>`SELECT space_id FROM spaces WHERE space_id = ${scope.spaceId}`
            if (spaces.length === 0) return undefined
          }
        }
        const rows =
          scope.kind === BROWSER_SCOPE.home
            ? yield* sql<{
                readonly session_id: string
              }>`SELECT session_id FROM sessions WHERE space_id IS NULL ORDER BY session_id`
            : yield* sql<{
                readonly session_id: string
              }>`SELECT session_id FROM sessions WHERE space_id = ${scope.spaceId} ORDER BY session_id`
        const revisions = yield* sql<{ readonly revision: number }>`
          SELECT COALESCE(${journalHeadSequenceSql(sql, SESSION_LIFECYCLE_STREAM_ID)}, 0) AS revision
        `
        return {
          revision: revisions[0]?.revision ?? 0,
          scope,
          sessionIds: rows.map((row) => row.session_id)
        }
      })
    ).pipe(
      Effect.mapError((cause) =>
        queryError("browser_scope", "Could not read browser membership", cause)
      )
    )
  })

  const openSpaceChats = Effect.fn("SqliteSessionQueries.openSpaceChats")(function* (
    spaceId: string
  ) {
    return yield* sql<{ readonly sessionId: string; readonly name: string | null }>`
      SELECT session_id AS sessionId, name FROM sessions
      WHERE space_id = ${spaceId} AND archived_at IS NULL AND session_type <> 'agent'
      ORDER BY started_at, session_id
    `.pipe(
      Effect.mapError((cause) =>
        queryError("space_chats", "Could not read the Space's chats", cause)
      )
    )
  })

  const sessionIdForRef = Effect.fn("SqliteSessionQueries.sessionIdForRef")(function* (
    publicRef: string
  ) {
    const rows = yield* sql<{ readonly session_id: string }>`
      SELECT session_id FROM sessions WHERE public_ref = ${publicRef} LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        queryError("session_ref", "Could not resolve a chat reference", cause)
      )
    )
    return rows[0]?.session_id ?? null
  })

  const loadCapture = (sessionId: string) =>
    loadHeaderSnapshot(sessionId).pipe(
      Effect.map((snapshot) => (snapshot === null ? undefined : readCapture(snapshot.metadata)))
    )

  const readToolEvidence: SessionQueries["Service"]["readToolEvidence"] = (input) =>
    writer
      .withToolResults(readSessionToolEvidence(sql, input))
      .pipe(
        Effect.mapError((cause) =>
          queryError("tool_evidence", "Could not read durable tool evidence", cause)
        )
      )

  return SessionQueries.of({
    readToolEvidence,
    load,
    loadHeaderSnapshot,
    loadCapture,
    loadHistoryHeader,
    sessionIdForRef,
    listDirectAgentChildren,
    loadNameSeed,
    blockingWork,
    openSpaceChats,
    browserScope
  })
}
