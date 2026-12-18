import type { SqlClient } from "effect/unstable/sql"
import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"

import type { RevertOptions, SessionStore } from "../sessions/store.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import {
  COMPACTION_KIND,
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  visibleMessageCount
} from "../transcript/model.js"
import { JsonObjectSchema } from "../json.js"
import {
  loadActiveContext,
  OptionalInputTokens,
  preserveSessionError,
  replaceActiveContext,
  requireSessionId,
  storeError
} from "./session-rows.js"
import { activeSessionExternalWorkPredicate, activeSessionRunPredicate } from "./session-archive.js"
import { appendQuestionChanges } from "./run-question-read.js"
import { decodeJson, decodeWith, encodeJson } from "./json.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { messageTurnIdSql, rebuildSessionTurns } from "./turns.js"
import { restoreKeyMessageCopies } from "./chat-transcript.js"
import { clearContextVm } from "./context-vm.js"
import { activePostPrepStatusList } from "./status-sets.js"

type ContextMutation = "clear" | "reset" | "revert"

interface MutableSessionRow {
  readonly session_id: string
  readonly context_generation: number
  readonly active_message_count: number
  readonly archived_at: string | null
  readonly metadata: string | null
  readonly has_active_run: number
  readonly has_active_external_work: number
  readonly has_pending_approval: number
  readonly has_compaction: number
}

const loadMutableSession = Effect.fn("SqliteSessionStore.loadMutableSession")(function* (
  sql: PersistenceDeps["writer"]["sql"],
  sessionId: string | null,
  operation: ContextMutation
) {
  const target =
    sessionId === null
      ? sql`WHERE s.archived_at IS NULL ORDER BY s.last_activity DESC, s.session_id DESC`
      : sql`WHERE s.session_id = ${sessionId}`
  const row = (yield* sql<MutableSessionRow>`
    SELECT s.session_id, s.context_generation, s.active_message_count, s.archived_at, s.metadata,
           ${activeSessionRunPredicate(sql)} AS has_active_run,
           ${activeSessionExternalWorkPredicate(sql)} AS has_active_external_work,
           EXISTS (
             SELECT 1 FROM pending_approvals AS approval
             WHERE approval.session_id = s.session_id AND approval.delivery_mode = 'pause'
               AND approval.status = 'pending'
           ) AS has_pending_approval,
           EXISTS(SELECT 1 FROM chat_compactions WHERE session_id = s.session_id) AS has_compaction
    FROM sessions AS s ${target} LIMIT 1`)[0]
  if (row === undefined) return null
  if (
    ![
      row.has_active_run,
      row.has_active_external_work,
      row.has_pending_approval,
      row.has_compaction
    ].every((value) => value === 0 || value === 1)
  ) {
    return yield* storeError(
      operation,
      "storage",
      "Session context flags are corrupt",
      row.session_id
    )
  }
  if (row.has_active_run === 1 || row.has_active_external_work === 1) {
    return yield* storeError(
      operation,
      "conflict",
      row.has_pending_approval === 1
        ? "Arden is waiting on an approval in this chat. Answer it first."
        : "Arden is still finishing work in this chat. Try again when it stops.",
      row.session_id
    )
  }
  return row
})

const turnIdsOf = Effect.fn("Sqlite.turnIdsOf")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  messageIds: ReadonlyArray<string>
) {
  if (messageIds.length === 0) return []
  const rows = yield* sql<{ readonly turn_id: string }>`
    SELECT DISTINCT ${messageTurnIdSql(sql, "session_messages")} AS turn_id
    FROM session_messages
    WHERE session_id = ${sessionId} AND message_id IN ${sql.in(messageIds)}
      AND ${messageTurnIdSql(sql, "session_messages")} IS NOT NULL`
  return rows.map((row) => row.turn_id)
})

const deleteGoneTurnRecordsInTransaction = Effect.fn("Sqlite.deleteGoneTurnRecords")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendEventInTransaction">
    readonly sessionId: string
    readonly turnIds: ReadonlyArray<string>
  }) {
    const { sql } = options
    if (options.turnIds.length === 0) return
    const questions = yield* sql<{ readonly question_id: string }>`SELECT question.question_id
      FROM run_questions AS question
      JOIN chat_runs AS run ON run.run_id = question.run_id
      WHERE run.session_id = ${options.sessionId}
        AND json_extract(run.metadata_json, '$.turn_id') IN ${sql.in(options.turnIds)}
        AND json_extract(run.metadata_json, '$.run_context.task') IS NULL
        AND NOT EXISTS (SELECT 1 FROM session_turns AS turn
          WHERE turn.session_id = run.session_id
            AND turn.turn_id = json_extract(run.metadata_json, '$.turn_id'))`
    const questionIds = questions.map((question) => question.question_id)
    if (questionIds.length === 0) return
    yield* appendQuestionChanges({ sql, sessionEvents: options.sessionEvents, questionIds })
    yield* sql`DELETE FROM space_task_holds WHERE question_id IN ${sql.in(questionIds)}`
    yield* sql`DELETE FROM run_questions WHERE question_id IN ${sql.in(questionIds)}`
  }
)

const RevertOptionsSchema = Schema.Struct({
  sessionId: Schema.optionalKey(Schema.UndefinedOr(Schema.NonEmptyString)),
  turns: Schema.optionalKey(Schema.UndefinedOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)))),
  messageId: Schema.optionalKey(Schema.UndefinedOr(Schema.NonEmptyString))
})

const extractText = (rawContent: unknown): string => {
  if (typeof rawContent === "string") return rawContent
  if (!Array.isArray(rawContent)) return ""
  return rawContent
    .flatMap((block) =>
      typeof block === "object" &&
      block !== null &&
      !Array.isArray(block) &&
      block.type === CONTENT_BLOCK_TYPE.text &&
      typeof block.text === "string" &&
      block.text.length > 0
        ? [block.text]
        : []
    )
    .join("\n\n")
}

export const makeSessionContext = ({
  writer,
  sessionEvents,
  chatEvents
}: Pick<PersistenceDeps, "writer"> & {
  readonly sessionEvents: Pick<
    PersistenceDeps["sessionEvents"],
    "appendInTransaction" | "appendEventInTransaction"
  >
  readonly chatEvents: Pick<PersistenceDeps["chatEvents"], "appendInTransaction">
}): Pick<SessionStore["Service"], "clear" | "resetContext" | "revert"> => {
  const sql = writer.sql

  const clear = Effect.fn("SqliteSessionStore.clear")(function* (sessionIdInput?: string) {
    const sessionId =
      sessionIdInput === undefined ? null : yield* requireSessionId(sessionIdInput, "clear")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const row = yield* loadMutableSession(sql, sessionId, "clear")
          if (row === null) return undefined
          const timestamp = DateTime.formatIso(yield* DateTime.now)
          const updated = yield* sql<{ readonly session_id: string }>`
            UPDATE sessions
            SET metadata = json_remove(COALESCE(metadata, '{}'), '$.last_input_tokens'),
                context_generation = context_generation + 1,
                last_activity = ${timestamp}, has_unread = 0
            WHERE session_id = ${row.session_id} AND context_generation = ${row.context_generation}
            RETURNING session_id`
          if (updated.length !== 1) {
            return yield* storeError(
              "clear",
              "conflict",
              "This chat changed while it was being cleared. Try again.",
              row.session_id
            )
          }
          const clearedTurns = yield* sql<{ readonly turn_id: string }>`
            SELECT turn_id FROM session_turns WHERE session_id = ${row.session_id}`
          yield* restoreKeyMessageCopies(sql, row.session_id)
          yield* sql`DELETE FROM session_messages WHERE session_id = ${row.session_id}`
          yield* sql`DELETE FROM session_turns WHERE session_id = ${row.session_id}`
          yield* sql`DELETE FROM chat_compactions WHERE session_id = ${row.session_id}`
          yield* clearContextVm(sql, row.session_id)
          yield* deleteGoneTurnRecordsInTransaction({
            sql,
            sessionEvents,
            sessionId: row.session_id,
            turnIds: clearedTurns.map((turn) => turn.turn_id)
          })
          yield* replaceActiveContext(sql, row.session_id, [])
          yield* sql`UPDATE post_preps
            SET status = 'skipped', settled_at = ${timestamp}
            WHERE session_id = ${row.session_id} AND status IN ${activePostPrepStatusList}`
          yield* sql`UPDATE automation_deliveries
            SET status = 'discarded', next_attempt_at = NULL,
              payload = json_set(COALESCE(json(payload), '{}'), '$.withdrawal',
                json_object('at', ${timestamp}, 'reason', 'parent_cleared'))
            WHERE status = 'pending'
              AND json_extract(payload, '$.kind') = 'post'
              AND json_extract(payload, '$.sessionId') = ${row.session_id}
              AND (
                json_extract(payload, '$.prep') IS NOT NULL
                OR json_array_length(json_extract(payload, '$.draftRefs')) > 0
              )`
          return row.session_id
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError("clear", "Could not clear the session", sessionId ?? undefined)
        )
      )
  })

  const resetContext = Effect.fn("SqliteSessionStore.resetContext")(function* (
    sessionIdInput?: string
  ) {
    const sessionId =
      sessionIdInput === undefined ? null : yield* requireSessionId(sessionIdInput, "reset")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const row = yield* loadMutableSession(sql, sessionId, "reset")
          if (row === null || row.archived_at !== null) return undefined
          const metadata = yield* decodeJson(JsonObjectSchema, row.metadata ?? "{}")
          const hasInputTokens = metadata["last_input_tokens"] !== undefined
          const hadActiveState = row.active_message_count > 0 || hasInputTokens
          const timestamp = DateTime.formatIso(yield* DateTime.now)
          const updated = yield* sql<{ readonly session_id: string }>`
            UPDATE sessions
            SET metadata = json_set(
                  json_remove(COALESCE(metadata, '{}'), '$.last_input_tokens'),
                  '$.context_reset_at',
                  ${timestamp}
                ),
                context_generation = context_generation + 1,
                last_activity = CASE
                  WHEN ${hadActiveState ? 1 : 0} = 1 THEN ${timestamp}
                  ELSE last_activity
                END,
                has_unread = 0
            WHERE session_id = ${row.session_id} AND context_generation = ${row.context_generation}
            RETURNING session_id`
          if (updated.length !== 1) {
            return yield* storeError(
              "reset",
              "conflict",
              "This chat changed while resetting context. Try again.",
              row.session_id
            )
          }
          yield* sql`DELETE FROM chat_event_deliveries
            WHERE session_id = ${row.session_id} AND event_key LIKE 'waiting:%'`
          yield* clearContextVm(sql, row.session_id)
          if (hadActiveState) {
            yield* replaceActiveContext(sql, row.session_id, [], { preserveVisibleCount: true })
            yield* sessionEvents.appendInTransaction("session_activity", row.session_id)
            yield* chatEvents.appendInTransaction({
              sessionId: row.session_id,
              events: [{ event: { type: "transcript_changed" } }]
            })
          }
          return { sessionId: row.session_id, messagesCleared: row.active_message_count }
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError(
            "reset",
            "Could not reset the session context",
            sessionId ?? undefined
          )
        )
      )
  })

  const revert = Effect.fn("SqliteSessionStore.revert")(function* (options: RevertOptions) {
    const valid = yield* decodeWith(RevertOptionsSchema, options, (cause) =>
      storeError("revert", "invalid", "Invalid revert-session request", options.sessionId, cause)
    )
    const sessionId = valid.sessionId ?? null

    return yield* writer
      .transact(
        Effect.gen(function* () {
          const row = yield* loadMutableSession(sql, sessionId, "revert")
          if (row === null) return undefined
          const projection = yield* loadActiveContext(sql, row.session_id)
          if (projection.length === 0) return undefined
          let target = -1
          if (valid.messageId !== undefined) {
            target = projection.findIndex(
              (message) =>
                message.message_id === valid.messageId || message.client_id === valid.messageId
            )
          } else {
            let remaining = valid.turns ?? 1
            for (let index = projection.length - 1; index >= 0; index -= 1) {
              const role = projection[index]?.role
              if (role !== ROLE.user && role !== ROLE.interaction) continue
              remaining -= 1
              if (remaining === 0) {
                target = index
                break
              }
            }
          }
          if (target < 0) return undefined

          const targetMessage = projection[target]
          if (targetMessage === undefined)
            return yield* storeError(
              "revert",
              "storage",
              "Revert target is corrupt",
              row.session_id
            )
          const userMessage = extractText(targetMessage.content)
          const discardedMessageIds = [
            ...new Set(projection.slice(target).map((message) => message.message_id))
          ]
          let replacement = projection.slice(0, target)
          let handoffIndex = -1
          for (let index = replacement.length - 1; index >= 0; index -= 1) {
            const receipt = replacement[index]?.compaction
            if (
              typeof receipt === "object" &&
              receipt !== null &&
              !Array.isArray(receipt) &&
              (receipt as Readonly<Record<string, unknown>>).kind === COMPACTION_KIND.sessionHandoff
            ) {
              handoffIndex = index
              break
            }
          }
          let renewedHandoff: {
            readonly message: StoredMessageEnvelope
            readonly messageJson: string
          } | null = null
          const previous = handoffIndex >= 0 ? replacement[handoffIndex] : undefined
          if (previous !== undefined) {
            const previousReceipt = previous.compaction as Readonly<Record<string, unknown>>
            const compactionId = yield* nextId
            const copyStrings = (value: unknown) =>
              Array.isArray(value) && value.every((item) => typeof item === "string")
                ? [...new Set(value)]
                : undefined
            const toolResultRefs = copyStrings(previousReceipt.tool_result_refs)
            const backgroundResultRefs = copyStrings(previousReceipt.background_result_refs)
            const message: StoredMessageEnvelope = {
              message_id: compactionId,
              role: ROLE.handoff,
              created_at: DateTime.formatIso(yield* DateTime.now),
              content: previous.content ?? "",
              compaction: {
                compaction_id: compactionId,
                kind: COMPACTION_KIND.sessionHandoff,
                ...(typeof previousReceipt.message_start_id === "string"
                  ? { message_start_id: previousReceipt.message_start_id }
                  : {}),
                ...(typeof previousReceipt.message_end_id === "string"
                  ? { message_end_id: previousReceipt.message_end_id }
                  : {}),
                parent_compaction_id: previous.message_id,
                reason: "user_rewind",
                messages_before: projection.length,
                messages_after: replacement.length,
                preserved_tail_ids: replacement
                  .slice(handoffIndex + 1)
                  .map((item) => item.message_id),
                ...(toolResultRefs === undefined ? {} : { tool_result_refs: toolResultRefs }),
                ...(backgroundResultRefs === undefined
                  ? {}
                  : { background_result_refs: backgroundResultRefs })
              }
            }
            const messageJson = yield* encodeJson(StoredMessageEnvelopeSchema, {
              ...message,
              turn_id: compactionId
            })
            replacement = [
              ...replacement.slice(0, handoffIndex),
              message,
              ...replacement.slice(handoffIndex + 1)
            ]
            renewedHandoff = { message, messageJson }
          }
          const metadata = yield* decodeJson(JsonObjectSchema, row.metadata ?? "{}")
          const lastInputTokens = yield* Schema.decodeUnknownEffect(OptionalInputTokens)(
            metadata.last_input_tokens ?? null
          )
          const { last_input_tokens: _reading, ...settings } = metadata
          const metadataJson = yield* encodeJson(
            JsonObjectSchema,
            lastInputTokens === null || lastInputTokens === 0
              ? settings
              : { ...settings, last_input_tokens: lastInputTokens }
          )
          const timestamp = DateTime.formatIso(yield* DateTime.now)
          if (renewedHandoff !== null) {
            const sequence = (yield* sql<{ readonly value: number }>`
              SELECT COALESCE(MAX(seq) + 1, 0) AS value FROM session_messages
              WHERE session_id = ${row.session_id}`)[0]?.value
            if (sequence === undefined || !Number.isSafeInteger(sequence) || sequence < 0) {
              return yield* storeError(
                "revert",
                "storage",
                "Could not allocate the renewed handoff sequence",
                row.session_id
              )
            }
            yield* sql`
              INSERT INTO session_messages (
                session_id, message_id, seq, role, message_json, client_id, created_at, search_text
              ) VALUES (
                ${row.session_id}, ${renewedHandoff.message.message_id}, ${sequence},
                ${ROLE.handoff}, ${renewedHandoff.messageJson}, NULL, ${renewedHandoff.message.created_at},
                NULL)`
            yield* sql`
              INSERT INTO chat_compactions (
                compaction_id, session_id, boundary_seq, messages_before, messages_after, created_at
              ) VALUES (
                ${renewedHandoff.message.message_id}, ${row.session_id}, ${sequence},
                ${projection.length}, ${replacement.length}, ${renewedHandoff.message.created_at})`
          }
          const updated = yield* sql<{ readonly session_id: string }>`
            UPDATE sessions
            SET metadata = ${metadataJson}, context_generation = context_generation + 1,
                last_activity = ${timestamp}, has_unread = 0
            WHERE session_id = ${row.session_id} AND context_generation = ${row.context_generation}
            RETURNING session_id`
          if (updated.length !== 1) {
            return yield* storeError(
              "revert",
              "conflict",
              "This chat changed while it was being reverted. Try again.",
              row.session_id
            )
          }
          const firstDiscarded =
            discardedMessageIds.length === 0
              ? []
              : yield* sql<{ readonly seq: number | null }>`
                  SELECT MIN(seq) AS seq FROM session_messages
                  WHERE session_id = ${row.session_id} AND message_id IN ${sql.in(discardedMessageIds)}`
          const discardedTurnIds = yield* turnIdsOf(sql, row.session_id, discardedMessageIds)
          yield* restoreKeyMessageCopies(sql, row.session_id, discardedMessageIds)
          yield* Effect.forEach(
            discardedMessageIds,
            (messageId) =>
              sql`DELETE FROM session_messages WHERE session_id = ${row.session_id} AND message_id = ${messageId}`,
            { discard: true }
          )
          const discardedVisible = visibleMessageCount(projection.slice(target))
          yield* replaceActiveContext(sql, row.session_id, replacement, {
            preserveVisibleCount: true
          })
          if (discardedVisible > 0) {
            yield* sql`UPDATE sessions
              SET visible_message_count = MAX(0, visible_message_count - ${discardedVisible})
              WHERE session_id = ${row.session_id}`
          }
          if (replacement.length === 0) {
            yield* sql`UPDATE sessions
              SET metadata = json_remove(COALESCE(metadata, '{}'), '$.last_input_tokens')
              WHERE session_id = ${row.session_id}`
          }
          yield* rebuildSessionTurns(sql, row.session_id, {
            fromSeq: firstDiscarded[0]?.seq ?? 0
          })
          yield* deleteGoneTurnRecordsInTransaction({
            sql,
            sessionEvents,
            sessionId: row.session_id,
            turnIds: discardedTurnIds
          })
          return { userMessage, revertedCount: projection.length - target }
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError("revert", "Could not revert the session", sessionId ?? undefined)
        )
      )
  })

  return { clear, resetContext, revert }
}
