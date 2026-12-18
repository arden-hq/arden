import { AUTOMATION_CONTEXT_MODE } from "@arden-hq/protocol/automations"
import { ActiveRunStatusSchema } from "@arden-hq/protocol/effect/chat"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqlClient } from "effect/unstable/sql"

import type { PersistenceDeps } from "./deps.js"
import {
  loadContextVmProjectionOps,
  projectContextVm,
  writeContextVmAnchors,
  writeContextVmProjection
} from "./context-vm.js"
import { restoreCollapseAnchors } from "../context-vm/model.js"
import { ActiveContextError, loadActiveContext, replaceActiveContext } from "./session-rows.js"
import {
  CONTEXT_COMPACTION_PURPOSE,
  type ContextCompactionCommitInput,
  type ContextCompactionOperation,
  type ContextCompactionSnapshotInput,
  ContextCompactionStore,
  ContextCompactionStoreError
} from "../compaction/store.js"
import { STORE_REASON } from "../errors.js"
import { activeRunStatusList, openPendingApprovalSql } from "./status-sets.js"
import { appendSessionTurn, currentSessionTurnId, makeOwnerWordsIn } from "./turns.js"
import { chatArrivalWaitingSql } from "./chat-queue.js"
import { decodeJson, decodeWith, encodeJson } from "./json.js"
import {
  messageAuthor,
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  type TranscriptMessageDraft,
  TranscriptMessageDraftSchema
} from "../transcript/model.js"
import { sessionBlockingWorkPredicate } from "./session-archive.js"
import { taskUnfinishedSql } from "./task-status-sql.js"
import { type ChatSummary, SummaryStore, SummaryStoreError } from "../summaries/store.js"
import { JsonObjectSchema } from "../json.js"
import { userChatSql } from "./chat-ownership.js"

interface ChatSummaryRow {
  readonly session_id: string
  readonly public_ref: string
  readonly name: string | null
  readonly space_id: string | null
  readonly last_activity: string
  readonly title: string
  readonly summary: string
  readonly topics_json: string
  readonly through_sequence: number
  readonly run_id: string | null
  readonly updated_at: string
}

const Strings = Schema.Array(Schema.String)
const summaryErr =
  (operation: SummaryStoreError["operation"], message: string) =>
  (cause: unknown): SummaryStoreError =>
    new SummaryStoreError({ operation, reason: "storage", message, cause })

export const makeSummaryStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): SummaryStore["Service"] => {
  const sql = writer.sql
  const chats = Effect.fn("SqliteSummaryStore.chats")(
    function* (sessionIds: ReadonlyArray<string>) {
      if (sessionIds.length === 0) return new Map<string, ChatSummary>()
      const rows = yield* sql<ChatSummaryRow>`
        SELECT c.session_id, s.public_ref, s.name, s.space_id, s.last_activity, c.title, c.summary,
               c.topics_json, c.through_sequence, c.run_id, c.updated_at
        FROM chat_summaries AS c JOIN sessions AS s USING (session_id)
        WHERE c.session_id IN ${sql.in(sessionIds)}`
      const summaries = yield* Effect.forEach(rows, (row) =>
        decodeJson(Strings, row.topics_json).pipe(
          Effect.map((topics): ChatSummary => ({
            sessionId: row.session_id,
            publicRef: row.public_ref,
            chatName: row.name,
            spaceId: row.space_id,
            lastActivity: row.last_activity,
            title: row.title,
            summary: row.summary,
            topics,
            throughSequence: row.through_sequence,
            runId: row.run_id,
            updatedAt: row.updated_at
          }))
        )
      )
      return new Map(summaries.map((s) => [s.sessionId, s]))
    },
    Effect.mapError(summaryErr("chat", "Could not read the chat summary"))
  )

  return SummaryStore.of({
    setChat: Effect.fn("SqliteSummaryStore.setChat")(
      function* (input: Parameters<SummaryStore["Service"]["setChat"]>[0]) {
        const now = DateTime.formatIso(yield* DateTime.now)
        const saved = yield* writer.run(sql<{ readonly session_id: string }>`
          INSERT INTO chat_summaries (session_id, title, summary, topics_json, through_sequence, run_id, updated_at)
          VALUES (${input.sessionId}, ${input.title}, ${input.summary}, ${JSON.stringify(input.topics)},
                  ${input.throughSequence}, ${input.runId}, ${now})
          ON CONFLICT (session_id) DO UPDATE SET
            title = excluded.title, summary = excluded.summary, topics_json = excluded.topics_json,
            through_sequence = excluded.through_sequence, run_id = excluded.run_id, updated_at = excluded.updated_at
          WHERE excluded.through_sequence >= chat_summaries.through_sequence
          RETURNING session_id`)
        return saved.length > 0
      },
      Effect.mapError(summaryErr("set_chat", "Could not save the chat summary"))
    ),
    chats,
    chat: (sessionId) =>
      chats([sessionId]).pipe(Effect.map((found) => found.get(sessionId) ?? null))
  })
}

interface SessionRow {
  readonly session_id: string
  readonly public_ref: string
  readonly source_ref: string | null
  readonly metadata: string | null
  readonly chat_model: string | null
  readonly context_generation: number
  readonly active_message_count: number
  readonly context_from_seq: number | null
  readonly context_head_seq: number | null
}

interface ActiveRunRow {
  readonly run_id: string
  readonly turn_id: string | null
  readonly status: string
  readonly model_id: string | null
  readonly reasoning_effort: string | null
  readonly context_mode: string | null
}

const contextVersion = (row: SessionRow, contextVmVersion: string): string =>
  [
    row.context_generation,
    row.context_from_seq ?? "array",
    row.context_head_seq ?? "",
    row.active_message_count,
    contextVmVersion
  ].join(":")

const error = (
  operation: ContextCompactionOperation,
  reason: ContextCompactionStoreError["reason"],
  message: string,
  fields: { readonly sessionId?: string; readonly runId?: string; readonly cause?: unknown } = {}
) =>
  new ContextCompactionStoreError({
    operation,
    reason,
    message,
    ...(fields.sessionId === undefined ? {} : { sessionId: fields.sessionId }),
    ...(fields.runId === undefined ? {} : { runId: fields.runId }),
    ...(fields.cause === undefined ? {} : { cause: fields.cause })
  })

const mapStorage =
  (
    operation: ContextCompactionOperation,
    message: string,
    fields: { readonly sessionId?: string; readonly runId?: string } = {}
  ) =>
  (cause: unknown): ContextCompactionStoreError =>
    cause instanceof ContextCompactionStoreError
      ? cause
      : error(operation, "storage", message, { ...fields, cause })

const invalidInput = (operation: ContextCompactionOperation) => (cause: unknown) =>
  error(operation, "invalid", "Invalid compaction input", { cause })

const loadMessages = (
  sql: SqlClient.SqlClient,
  input: ContextCompactionSnapshotInput,
  operation: ContextCompactionOperation
) =>
  loadActiveContext(sql, input.sessionId).pipe(
    Effect.mapError((cause) =>
      cause instanceof ActiveContextError
        ? error(
            operation,
            cause.reason === STORE_REASON.corrupt ? STORE_REASON.corrupt : STORE_REASON.invalid,
            cause.message,
            { ...input, cause }
          )
        : error(operation, "storage", "Could not load the active context", { ...input, cause })
    )
  )

const load = Effect.fn("SqliteContextCompactionStore.load")(function* (
  sql: SqlClient.SqlClient,
  input: ContextCompactionSnapshotInput,
  operation: ContextCompactionOperation
) {
  if (input.purpose === CONTEXT_COMPACTION_PURPOSE.idle) {
    if (input.runId !== undefined)
      return yield* error(operation, "invalid", "Idle compaction cannot own a run", input)
    const eligible = yield* sql<{ readonly eligible: number }>`
      SELECT 1 AS eligible FROM sessions AS s
      WHERE s.session_id = ${input.sessionId} AND s.archived_at IS NULL
        AND ${userChatSql("s")}
        AND NOT (${sessionBlockingWorkPredicate(sql)})
        AND NOT EXISTS (SELECT 1 FROM session_queued_messages WHERE session_id = s.session_id)
        AND NOT EXISTS (SELECT 1 FROM pending_approvals WHERE session_id = s.session_id AND ${openPendingApprovalSql()})
        AND NOT EXISTS (SELECT 1 FROM space_tasks WHERE home_session_id = s.session_id AND runs_in = 'chat' AND ${taskUnfinishedSql()})
        AND NOT ${chatArrivalWaitingSql(sql, sql`s.session_id`)}
        AND NOT EXISTS (SELECT 1 FROM sessions AS child JOIN chat_runs AS run ON run.session_id = child.session_id
          WHERE child.parent_session_id = s.session_id AND run.status IN ${activeRunStatusList})
      LIMIT 1`.pipe(
      Effect.mapError(mapStorage(operation, "Could not inspect idle compaction admission", input))
    )
    if (eligible.length === 0) {
      return yield* error(
        operation,
        "conflict",
        "Idle compaction requires a personal chat without pending work",
        input
      )
    }
  }
  const rows = yield* sql<SessionRow>`
    SELECT session_id, public_ref, metadata, chat_model,
           (SELECT public_ref FROM sessions AS source
            WHERE source.session_id = COALESCE(
              json_extract(sessions.metadata, '$.fork_origin.sourceSessionId'),
              sessions.parent_session_id
            )) AS source_ref,
           context_generation, active_message_count, context_from_seq, context_head_seq
    FROM sessions WHERE session_id = ${input.sessionId} AND archived_at IS NULL LIMIT 1`.pipe(
    Effect.mapError(mapStorage(operation, "Could not load compaction Session", input))
  )
  const row = rows[0]
  if (row === undefined)
    return yield* error(operation, "not_found", "Active Session was not found", input)
  const corrupt = (msg: string) => (cause: unknown) =>
    error(operation, "corrupt", msg, { ...input, cause })
  const generation = yield* Schema.decodeUnknownEffect(Schema.Natural)(row.context_generation).pipe(
    Effect.mapError(corrupt("Session context generation is corrupt"))
  )
  const count = yield* Schema.decodeUnknownEffect(Schema.Natural)(row.active_message_count).pipe(
    Effect.mapError(corrupt("Session active message count is corrupt"))
  )
  const metadata = yield* decodeJson(JsonObjectSchema, row.metadata ?? "{}").pipe(
    Effect.mapError(corrupt("Session metadata is corrupt"))
  )
  const activeRows = yield* sql<ActiveRunRow>`
    SELECT run_id, json_extract(metadata_json, '$.turn_id') AS turn_id, status, model_id,
           reasoning_effort, json_extract(metadata_json, '$.automation.context_mode') AS context_mode
    FROM chat_runs WHERE session_id = ${input.sessionId} AND status IN ${activeRunStatusList}
    ORDER BY updated_at DESC, started_at DESC, run_id DESC`.pipe(
    Effect.mapError(mapStorage(operation, "Could not inspect active Chat runs", input))
  )
  if (activeRows.length > 1)
    return yield* error(operation, "corrupt", "Session has multiple active Chat runs", input)
  let active = activeRows[0] ?? null
  if (input.runId === undefined && active !== null) {
    return yield* error(operation, "conflict", "Manual compaction requires an idle Session", {
      sessionId: input.sessionId,
      runId: active.run_id
    })
  }
  if (input.runId !== undefined && active?.run_id !== input.runId) {
    return yield* error(
      operation,
      "conflict",
      "Automatic compaction requires the matching active run",
      input
    )
  }
  if (input.runId !== undefined && active?.context_mode === AUTOMATION_CONTEXT_MODE.fresh) {
    return yield* error(
      operation,
      "conflict",
      "Automatic compaction requires a run that carries the Session context",
      input
    )
  }
  if (active !== null) {
    const runFields = { sessionId: input.sessionId, runId: active.run_id }
    yield* Schema.decodeUnknownEffect(ActiveRunStatusSchema)(active.status).pipe(
      Effect.mapError((cause) =>
        error(operation, "corrupt", "Active Chat run status is corrupt", { ...runFields, cause })
      )
    )
    const turnId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(active.turn_id).pipe(
      Effect.mapError((cause) =>
        error(operation, "corrupt", "Active Chat run has no durable turn id", {
          ...runFields,
          cause
        })
      )
    )
    active = { ...active, turn_id: turnId }
  }
  return {
    row: { ...row, context_generation: generation, active_message_count: count },
    metadata,
    run: active
  }
})

const selectTail = Effect.fn("SqliteContextCompactionStore.selectTail")(function* (
  current: ReadonlyArray<StoredMessageEnvelope>,
  messagesBefore: number,
  handoff: TranscriptMessageDraft,
  operation: ContextCompactionOperation,
  sessionId: string,
  runId?: string
) {
  const fields = { sessionId, ...(runId === undefined ? {} : { runId }) }
  const bad = (msg: string) => error(operation, "invalid", msg, fields)
  const receipt = handoff.compaction
  if (receipt === null) return yield* bad("Compaction commit requires a Session handoff")
  const ids = receipt.preservedTailIds
  const boundary =
    ids.length === 0 ? current.length : current.findIndex((m) => m.message_id === ids[0])
  if (boundary < 0) return yield* bad("Preserved compaction tail is not in the active projection")
  const tail = current.slice(boundary)
  if (tail.length !== ids.length || tail.some((m, i) => m.message_id !== ids[i]))
    return yield* bad("Preserved compaction ids must be an exact active suffix")
  if (boundary === 0) return yield* bad("Compaction must replace a non-empty active prefix")
  if (receipt.messagesBefore !== messagesBefore || receipt.messagesAfter !== tail.length + 1)
    return yield* bad("Compaction receipt counts do not match its projection")
  if (receipt.messagesAfter >= receipt.messagesBefore)
    return yield* bad("Compaction must reduce the active message count")
  if (receipt.messageStart !== undefined && receipt.messageStart !== 0)
    return yield* bad("Compaction must replace the active prefix")
  if (receipt.messageEnd !== undefined && receipt.messageEnd !== boundary)
    return yield* bad("Compaction boundary does not match its preserved tail")
  if (receipt.messageStartId !== undefined && receipt.messageStartId !== current[0]?.message_id)
    return yield* bad("Compaction start id does not match the active prefix")
  if (
    receipt.messageEndId !== undefined &&
    receipt.messageEndId !== current[boundary - 1]?.message_id
  )
    return yield* bad("Compaction end id does not match the active prefix")
  return tail
})

const snapshotInputSchema = Schema.Struct({
  purpose: Schema.optionalKey(Schema.Literal(CONTEXT_COMPACTION_PURPOSE.idle)),
  sessionId: Schema.NonEmptyString,
  runId: Schema.optionalKey(Schema.NonEmptyString)
})

const commitInputSchema = Schema.Struct({
  purpose: Schema.optionalKey(Schema.Literal(CONTEXT_COMPACTION_PURPOSE.idle)),
  sessionId: Schema.NonEmptyString,
  runId: Schema.optionalKey(Schema.NonEmptyString),
  expectedContextGeneration: Schema.Natural,
  expectedContextVersion: Schema.NonEmptyString,
  handoff: TranscriptMessageDraftSchema
})

export const makeContextCompactionStore = ({
  writer,
  reader,
  sessionEvents,
  chatEvents
}: Pick<
  PersistenceDeps,
  "writer" | "reader" | "sessionEvents" | "chatEvents"
>): ContextCompactionStore["Service"] => {
  const sql = writer.sql
  return ContextCompactionStore.of({
    snapshot: Effect.fn("SqliteContextCompactionStore.snapshot")(function* (
      input: ContextCompactionSnapshotInput
    ) {
      const valid = yield* decodeWith(snapshotInputSchema, input, invalidInput("snapshot"))
      return yield* writer
        .snapshot(
          Effect.gen(function* () {
            const loaded = yield* load(reader, valid, "snapshot")
            const active = yield* loadMessages(reader, valid, "snapshot")
            const ops = yield* loadContextVmProjectionOps(
              reader,
              valid.sessionId,
              loaded.row.context_generation,
              active
            )
            const contextVmVersion = JSON.stringify(ops)
            const messages = projectContextVm({
              messages: active,
              ops,
              turnId: loaded.run?.turn_id ?? "",
              createdAt: DateTime.formatIso(yield* DateTime.now)
            }).messages
            const ownerWords = yield* makeOwnerWordsIn(reader)(
              valid.sessionId,
              messages.flatMap((m) => (m.role === ROLE.user ? [m.message_id] : []))
            )
            return {
              sessionId: loaded.row.session_id,
              sessionRef: loaded.row.public_ref,
              sourceSessionRef: loaded.row.source_ref ?? undefined,
              runId: loaded.run?.run_id ?? null,
              runAssignment:
                loaded.run !== null && loaded.run.model_id !== null
                  ? {
                      modelId: loaded.run.model_id,
                      reasoningEffort: loaded.run.reasoning_effort
                    }
                  : null,
              messages,
              ownerWords,
              activeMessageIds: active.map((message) => message.message_id),
              contextVmVersion,
              contextVersion: contextVersion(loaded.row, contextVmVersion),
              metadata: loaded.metadata,
              contextGeneration: loaded.row.context_generation
            }
          })
        )
        .pipe(
          Effect.mapError(mapStorage("snapshot", "Could not read the compaction Session", valid))
        )
    }),
    measure: Effect.fn("SqliteContextCompactionStore.measure")(function* (
      input: ContextCompactionSnapshotInput
    ) {
      const valid = yield* decodeWith(snapshotInputSchema, input, invalidInput("measure"))
      const loaded = yield* load(reader, valid, "measure")
      return {
        sessionId: loaded.row.session_id,
        runId: loaded.run?.run_id ?? null,
        modelId: loaded.run?.model_id ?? loaded.row.chat_model,
        messageCount: loaded.row.active_message_count,
        metadata: loaded.metadata
      }
    }),
    commit: Effect.fn("SqliteContextCompactionStore.commit")(function* (
      input: ContextCompactionCommitInput
    ) {
      const valid = yield* decodeWith(commitInputSchema, input, invalidInput("commit"))
      const receipt = valid.handoff.compaction
      if (receipt === null)
        return yield* error(
          "commit",
          "invalid",
          "Compaction commit requires a Session handoff",
          valid
        )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const loaded = yield* load(sql, valid, "commit")
            const current = yield* loadMessages(sql, valid, "commit")
            const ops = yield* loadContextVmProjectionOps(
              sql,
              valid.sessionId,
              loaded.row.context_generation,
              current
            )
            if (
              loaded.row.context_generation !== valid.expectedContextGeneration ||
              contextVersion(loaded.row, JSON.stringify(ops)) !== valid.expectedContextVersion
            ) {
              return yield* error(
                "commit",
                "conflict",
                "Session context changed while compaction was prepared",
                valid
              )
            }
            const handoffTurnId =
              loaded.run?.turn_id ?? (yield* currentSessionTurnId(sql, valid.sessionId))
            if (handoffTurnId === null || handoffTurnId.length === 0)
              return yield* error(
                "commit",
                "corrupt",
                "Compaction has no durable turn owner",
                valid
              )
            const projection = projectContextVm({
              messages: current,
              ops,
              turnId: handoffTurnId,
              createdAt: valid.handoff.envelope.created_at
            })
            const tail = yield* selectTail(
              projection.messages,
              current.length,
              valid.handoff,
              "commit",
              valid.sessionId,
              valid.runId
            )
            if (current.some((m) => m.message_id === valid.handoff.messageId))
              return yield* error(
                "commit",
                "invalid",
                "Session handoff id is already active",
                valid
              )
            const existing = yield* sql<{ readonly present: number }>`
              SELECT 1 AS present FROM session_messages
              WHERE session_id = ${valid.sessionId} AND message_id = ${valid.handoff.messageId} LIMIT 1`
            if (existing.length > 0)
              return yield* error("commit", "conflict", "Session handoff id already exists", valid)
            yield* writeContextVmProjection(sql, valid.sessionId, projection, handoffTurnId)
            const { kept, reanchored } = restoreCollapseAnchors(projection.messages, tail)
            yield* writeContextVmAnchors(sql, valid.sessionId, reanchored)
            const handoffEnvelope = { ...valid.handoff.envelope, turn_id: handoffTurnId }
            const messageJson = yield* encodeJson(
              StoredMessageEnvelopeSchema,
              handoffEnvelope
            ).pipe(
              Effect.mapError((cause) =>
                error("commit", "invalid", "Session handoff cannot be encoded", { ...valid, cause })
              )
            )
            const sequences = yield* sql<{ readonly value: number }>`
              SELECT COALESCE(MAX(seq) + 1, 0) AS value FROM session_messages WHERE session_id = ${valid.sessionId}`
            const sequence = sequences[0]?.value ?? 0
            if (!Number.isSafeInteger(sequence) || sequence < 0)
              return yield* error(
                "commit",
                "corrupt",
                "Session transcript sequence is invalid",
                valid
              )
            yield* sql`
              INSERT INTO session_messages (
                session_id, message_id, seq, role, message_json, client_id, created_at, search_text, author
              ) VALUES (
                ${valid.sessionId}, ${valid.handoff.messageId}, ${sequence}, ${valid.handoff.role},
                ${messageJson}, ${valid.handoff.clientId}, ${valid.handoff.envelope.created_at},
                ${valid.handoff.searchText}, ${messageAuthor(valid.handoff.envelope)}
              )`
            yield* sql`
              INSERT INTO chat_compactions (
                compaction_id, session_id, boundary_seq, messages_before, messages_after, created_at
              ) VALUES (
                ${receipt.compactionId}, ${valid.sessionId}, ${sequence}, ${receipt.messagesBefore},
                ${receipt.messagesAfter}, ${valid.handoff.envelope.created_at}
              )`
            const messages = [handoffEnvelope, ...kept]
            yield* replaceActiveContext(sql, valid.sessionId, messages)
            const nextMetadata = { ...loaded.metadata }
            delete nextMetadata.last_input_tokens
            const metadataJson = yield* encodeJson(JsonObjectSchema, nextMetadata).pipe(
              Effect.mapError((cause) =>
                error("commit", "invalid", "Compacted metadata cannot be encoded", {
                  ...valid,
                  cause
                })
              )
            )
            const timestamp = DateTime.formatIso(yield* DateTime.now)
            const updated = yield* sql<{ readonly context_generation: number }>`
              UPDATE sessions
              SET metadata = ${metadataJson},
                  context_generation = context_generation + 1,
                  last_activity = CASE WHEN ${valid.purpose === CONTEXT_COMPACTION_PURPOSE.idle ? 1 : 0} = 1
                    THEN last_activity ELSE ${timestamp} END
              WHERE session_id = ${valid.sessionId} AND archived_at IS NULL
                AND context_generation = ${valid.expectedContextGeneration}
              RETURNING context_generation`
            const nextGeneration = updated[0]?.context_generation
            if (updated.length !== 1 || nextGeneration === undefined) {
              return yield* error(
                "commit",
                "conflict",
                "Session context changed while compaction committed",
                valid
              )
            }
            yield* appendSessionTurn(sql, {
              sessionId: valid.sessionId,
              turnId: handoffTurnId,
              firstSequence: sequence,
              messages: [handoffEnvelope]
            })
            if (valid.purpose === CONTEXT_COMPACTION_PURPOSE.idle) {
              yield* sessionEvents.appendInTransaction("session_activity", valid.sessionId)
              yield* chatEvents.appendInTransaction({
                sessionId: valid.sessionId,
                events: [{ event: { type: "transcript_changed" } }]
              })
            }
            return {
              sessionId: valid.sessionId,
              contextGeneration: nextGeneration,
              messagesBefore: receipt.messagesBefore,
              messagesAfter: receipt.messagesAfter,
              messages
            }
          })
        )
        .pipe(Effect.mapError(mapStorage("commit", "Could not commit Session compaction", valid)))
    })
  })
}
