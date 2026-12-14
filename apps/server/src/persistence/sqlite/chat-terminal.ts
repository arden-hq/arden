import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type { SqlClient } from "effect/unstable/sql"
import { ChatRunErrorCodeSchema } from "@arden-hq/protocol/effect/chat"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { RUN_ACTIVITY_TARGET } from "@arden-hq/protocol/chat"
import { isTerminalRunStatus } from "@arden-hq/protocol/runs"

import { JsonObjectSchema } from "../json.js"
import { StoredRunTerminalResultSchema as RunTerminalResultSchema } from "../runs/stored-result.js"
import {
  announceAnswers,
  loadActiveRun,
  loadPendingInTransaction,
  loadRun,
  markPendingIngested,
  requireReceiptForRun,
  type RunRow,
  setCheckpoint
} from "./chat-queue.js"
import {
  appendMessagesInTransaction,
  assistantTextStart,
  historyTail,
  loadActiveMessages,
  loadSession,
  loadTranscriptEnvelopesById,
  MessageListSchema
} from "./chat-transcript.js"
import { appendRunSettledInTransaction, settleRun } from "./run-ending.js"
import { decodeJson, decodeJsonWith, encodeJson, encodeJsonWith } from "./json.js"
import { fenceRunCancellation } from "./run-cause.js"
import { conversationMessagePredicate, messageTurnIdSql } from "./turns.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { outToolStatusList } from "./status-sets.js"
import { recordFinalRunUsage } from "./run-authority.js"
import { runTotals, textEnd } from "./recovery-finish.js"
import {
  reconcileStoppedToolResultsInTransaction,
  settleTerminalToolsInTransaction
} from "./tool-terminal.js"
import { takeChatEventsBeforeQueued } from "./chat-events.js"
import {
  hideFromActiveContext,
  mapFailure,
  readableConversationSql,
  turnRecencySql,
  validateInput,
  writeError
} from "./session-rows.js"
import {
  type ChatWriteCancelRequest,
  type ChatWriteCancelResult,
  ChatWriteConflictError,
  type ChatWriteFailInput,
  type ChatWriteFinishInput,
  type ChatWriteFinishResult,
  ChatWriteStore
} from "../chat/store.js"
import { type RunCancelTarget, RunCancelTargetSchema } from "../chat/send-contracts.js"
import { isPrivateTextEnvelope, visibleAssistantText } from "../transcript/delivered-messages.js"
import {
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  visibleMessageCount
} from "../transcript/model.js"

const supersedeMessagesInTransaction = Effect.fn("SqlitePersistence.supersedeMessages")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly messageIds: ReadonlyArray<string>
    readonly active: ReadonlyArray<StoredMessageEnvelope>
  }
) {
  if (input.messageIds.length === 0)
    return { active: input.active, answerIds: [] as ReadonlyArray<string> }
  const rows = yield* sql<{ readonly seq: number; readonly message_json: string }>`
    SELECT seq, message_json FROM session_messages
    WHERE session_id = ${input.sessionId} AND message_id IN ${sql.in([...input.messageIds])}
    ORDER BY seq`
  const activeIds = new Set(input.active.map((message) => message.message_id))
  const marked: Array<StoredMessageEnvelope> = []
  const leftContext: Array<StoredMessageEnvelope> = []
  for (const row of rows) {
    const message = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json)
    if (message.superseded === true) continue
    const json = yield* encodeJson(StoredMessageEnvelopeSchema, { ...message, superseded: true })
    yield* sql`UPDATE session_messages SET message_json = ${json}, search_text = NULL
      WHERE session_id = ${input.sessionId} AND seq = ${row.seq}`
    marked.push(message)
    if (activeIds.has(message.message_id)) {
      yield* hideFromActiveContext(sql, input.sessionId, row.seq)
      leftContext.push(message)
    }
  }
  if (leftContext.length > 0) {
    yield* sql`
      UPDATE sessions
      SET active_message_count = active_message_count - ${leftContext.length},
          visible_message_count = visible_message_count - ${visibleMessageCount(leftContext)}
      WHERE session_id = ${input.sessionId}`
  }
  const gone = new Set(leftContext.map((message) => message.message_id))
  return {
    active: input.active.filter((message) => !gone.has(message.message_id)),
    answerIds: marked
      .filter((message) => message.role === ROLE.assistant)
      .map((message) => message.message_id)
  }
})

const finishInputSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  messages: MessageListSchema,
  result: Schema.optionalKey(RunTerminalResultSchema),
  stopReason: Schema.optionalKey(Schema.NonEmptyString),
  usage: Schema.optionalKey(
    Schema.Struct({
      prompt: Schema.Natural,
      completion: Schema.Natural,
      total: Schema.Natural,
      cache_read: Schema.Natural,
      cache_write: Schema.Natural,
      cost: Schema.optionalKey(Schema.Number)
    })
  ),
  lastInputTokens: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  terminalTextEnded: Schema.optionalKey(Schema.Boolean),
  supersededMessageIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString))
}).check(
  Schema.makeFilter((input) =>
    new Set(input.messages.map((message) => message.message_id)).size === input.messages.length
      ? undefined
      : { path: ["messages"], issue: "message ids must be unique" }
  )
)

const failInputSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  code: ChatRunErrorCodeSchema,
  message: Schema.NonEmptyString
})

const rejectUncertainMutationTerminal = Effect.fn(
  "SqliteChatWriteStore.rejectUncertainMutationTerminal"
)(function* (sql: SqlClient.SqlClient, run: RunRow, operation: "fail" | "cancel") {
  if (run.client_id === null) {
    return yield* writeError(operation, "corrupt", "Chat run has no client id", {
      sessionId: run.session_id,
      runId: run.run_id
    })
  }
  const rows = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM tool_calls AS call
    WHERE call.run_id = ${run.run_id} AND call.status IN ${outToolStatusList}
      AND call.changes_state = 1 LIMIT 1`
  if (rows.length > 0) {
    return yield* new ChatWriteConflictError({
      sessionId: run.session_id,
      clientId: run.client_id,
      message: "Resolve the state-changing tool outcome before stopping this run"
    })
  }
})

const keptTail = Effect.fn("SqliteChatWriteStore.keptTail")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly run: RunRow
    readonly operation: "fail" | "cancel"
    readonly timestamp: string
    readonly kept: ReadonlyArray<StoredMessageEnvelope>
    readonly activeMessages: ReadonlyArray<StoredMessageEnvelope>
  }
) {
  if (input.kept.length === 0) return []
  const kept = yield* validateInput(MessageListSchema, input.kept, input.operation).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not keep the stopped Run's output", {
        runId: input.run.run_id,
        cause
      }).pipe(Effect.as([]))
    )
  )
  if (kept.length === 0) return []
  const stored = new Set(
    (yield* sql<{ readonly message_id: string }>`
      SELECT message_id FROM session_messages
      WHERE session_id = ${input.run.session_id}
        AND message_id IN ${sql.in(kept.map((message) => message.message_id))}`).map(
      (row) => row.message_id
    )
  )
  const fresh = kept.filter((message) => {
    if (stored.has(message.message_id)) return false
    stored.add(message.message_id)
    return true
  })
  return yield* reconcileStoppedToolResultsInTransaction(sql, {
    operation: input.operation,
    sessionId: input.run.session_id,
    runId: input.run.run_id,
    terminalAt: input.timestamp,
    activeMessages: input.activeMessages,
    kept: fresh
  })
})

const terminateRunInTransaction = Effect.fn("SqliteChatWriteStore.terminateRun")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly chatEvents: PersistenceDeps["chatEvents"]
    readonly sessionEvents: PersistenceDeps["sessionEvents"]
    readonly run: RunRow
    readonly operation: "fail" | "cancel"
    readonly timestamp: string
    readonly kept: ReadonlyArray<StoredMessageEnvelope>
    readonly status: "error" | "cancelled"
    readonly stopReason: string
    readonly errorCode: string | null
    readonly errorMessage: string | null
    readonly terminalEvent: ChatProjectionEvent
    readonly terminal:
      | { readonly status: "failed"; readonly error: string }
      | { readonly status: "cancelled" }
  }) {
    const { sql, chatEvents, sessionEvents, run, operation, timestamp } = options
    const pending = yield* loadPendingInTransaction(sql, run, operation)
    const activeMessages = yield* loadActiveMessages(sql, run.session_id, operation)
    const appended = yield* keptTail(sql, {
      run,
      operation,
      timestamp,
      kept: options.kept,
      activeMessages
    })
    const recoveredTools = yield* settleTerminalToolsInTransaction(sql, {
      ending: "run_ended",
      operation,
      sessionId: run.session_id,
      runId: run.run_id,
      turnId: run.turn_id,
      terminalAt: timestamp,
      activeMessages,
      appendedMessages: appended,
      sessionEvents
    })
    const terminalMessages = [...appended, ...recoveredTools, ...pending.messages]
    if (terminalMessages.length > 0) {
      yield* appendMessagesInTransaction(
        sql,
        run.session_id,
        terminalMessages,
        timestamp,
        operation,
        run.turn_id
      )
      yield* announceAnswers({ sql, sessionEvents, messages: pending.messages })
    }
    const committed = yield* chatEvents.appendInTransaction({
      sessionId: run.session_id,
      events: [
        ...(terminalMessages.length === 0
          ? []
          : [
              {
                event: { type: "transcript_changed" } satisfies ChatProjectionEvent,
                runId: run.run_id
              }
            ]),
        { event: textEnd(run.assistant_message_id, run.session_id, undefined), runId: run.run_id },
        { event: options.terminalEvent, runId: run.run_id }
      ]
    })
    yield* sql`
    UPDATE chat_runs
    SET status = ${options.status}, stop_reason = ${options.stopReason}, updated_at = ${timestamp},
        ended_at = ${timestamp}, error_code = ${options.errorCode}, error_message = ${options.errorMessage}
    WHERE run_id = ${run.run_id}`
    yield* sql`
    UPDATE sessions
    SET last_activity = ${turnRecencySql(sql, { sessionId: run.session_id, turnId: run.turn_id, at: timestamp })}
    WHERE session_id = ${run.session_id}`
    yield* sql`
    UPDATE chat_idempotency_keys SET status = ${options.status}, updated_at = ${timestamp}
    WHERE session_id = ${run.session_id}
      AND (client_id = ${run.client_id} OR (run_id = ${run.run_id} AND status = 'queued'))`
    yield* setCheckpoint(
      sql,
      chatEvents,
      run.session_id,
      run.run_id,
      committed.headSequence,
      operation
    )
    yield* appendRunSettledInTransaction(sql, sessionEvents, run.run_id)
    yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
    yield* settleRun(
      { sql, sessionEvents, chatEvents },
      { runId: run.run_id, now: timestamp, terminal: options.terminal }
    )
    return committed
  }
)

const makeChatFinish = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">) => {
  const sql = writer.sql
  return Effect.fn("SqliteChatWriteStore.finish")(function* (input: ChatWriteFinishInput) {
    const valid = yield* validateInput(finishInputSchema, input, "finish")
    const now = yield* DateTime.now
    const timestamp = DateTime.formatIso(now)

    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadRun(sql, valid.runId, "finish")
          const ids = { sessionId: run.session_id, runId: run.run_id }
          const fail = (
            reason: "invalid" | "corrupt" | "terminal",
            message: string,
            cause?: unknown
          ) =>
            writeError("finish", reason, message, {
              ...ids,
              ...(cause === undefined ? {} : { cause })
            })
          if (isTerminalRunStatus(run.status))
            return yield* fail("terminal", "Chat run is already terminal")
          const session = yield* loadSession(sql, run.session_id, "finish")
          const activeMessages = yield* loadActiveMessages(sql, run.session_id, "finish")
          const appended = yield* historyTail(sql, ids, valid.messages, "finish")
          const isRunAssistant = (message: StoredMessageEnvelope) =>
            message.message_id === run.assistant_message_id && message.role === ROLE.assistant
          const projectedAssistant = valid.messages.filter(isRunAssistant)
          const transcript = yield* loadTranscriptEnvelopesById(
            sql,
            run.session_id,
            [...appended.map((message) => message.message_id), run.assistant_message_id],
            "finish"
          )
          const transcriptAssistant = transcript.filter(isRunAssistant)
          const runAssistantMessage = projectedAssistant[0] ?? transcriptAssistant[0]
          if (
            projectedAssistant.length > 1 ||
            transcriptAssistant.length > 1 ||
            runAssistantMessage === undefined
          ) {
            return yield* fail("invalid", "Chat history must contain the run assistant message")
          }
          const assistantMessage =
            [...valid.messages].reverse().find((message) => message.role === ROLE.assistant) ??
            runAssistantMessage
          yield* requireReceiptForRun(sql, run, "finish")
          const pending = yield* loadPendingInTransaction(sql, run, "finish")
          const transcriptIds = new Set(transcript.map((message) => message.message_id))
          if (appended.some((message) => transcriptIds.has(message.message_id)))
            return yield* fail("invalid", "Chat history cannot reorder transcript messages")
          if (appended.some((message) => message.role === ROLE.system))
            return yield* fail("invalid", "Chat history cannot append system messages")
          if (
            pending.messages.some((message) =>
              valid.messages.some((known) => known.message_id === message.message_id)
            )
          ) {
            return yield* fail("invalid", "Chat history already contains a queued message")
          }
          const recoveredTools = yield* settleTerminalToolsInTransaction(sql, {
            ending: "run_ended",
            operation: "finish",
            sessionId: run.session_id,
            runId: run.run_id,
            turnId: run.turn_id,
            terminalAt: timestamp,
            activeMessages,
            appendedMessages: appended,
            sessionEvents
          })
          const news = yield* takeChatEventsBeforeQueued(sql, {
            run,
            queued: pending.messages.length,
            now,
            operation: "finish"
          })
          const appliedPending = pending.messages.map((message) => ({
            ...message,
            applied_at: timestamp
          }))
          const superseded = yield* supersedeMessagesInTransaction(sql, {
            sessionId: run.session_id,
            messageIds: valid.supersededMessageIds ?? [],
            active: [
              ...activeMessages,
              ...(yield* appendMessagesInTransaction(
                sql,
                run.session_id,
                [...appended, ...recoveredTools, ...news, ...appliedPending],
                timestamp,
                "finish",
                run.turn_id
              ))
            ]
          })
          const projection = superseded.active
          const replacedEvents =
            superseded.answerIds.length === 0
              ? []
              : [
                  {
                    event: {
                      type: "final_text_superseded",
                      run_id: run.run_id,
                      message_ids: [...superseded.answerIds],
                      state: "replaced"
                    } satisfies ChatProjectionEvent,
                    runId: run.run_id
                  }
                ]
          const textEndEvents =
            valid.terminalTextEnded === true
              ? []
              : [
                  {
                    event: textEnd(
                      assistantMessage.message_id,
                      run.session_id,
                      isPrivateTextEnvelope(assistantMessage)
                        ? visibleAssistantText(assistantMessage)
                        : assistantMessage.content
                    ),
                    runId: run.run_id
                  }
                ]
          const commitEvents = (
            events: ReadonlyArray<{ readonly event: ChatProjectionEvent; readonly runId: string }>
          ) =>
            chatEvents
              .appendInTransaction({ sessionId: run.session_id, events })
              .pipe(
                Effect.tap((c) =>
                  setCheckpoint(
                    sql,
                    chatEvents,
                    run.session_id,
                    run.run_id,
                    c.headSequence,
                    "finish"
                  )
                )
              )
          if (appliedPending.length > 0) {
            yield* markPendingIngested(sql, run, timestamp, "finish")
            yield* announceAnswers({ sql, sessionEvents, messages: appliedPending })
            const nextAssistantMessageId = yield* nextId
            yield* sql`UPDATE chat_runs
              SET assistant_message_id = ${nextAssistantMessageId}, updated_at = ${timestamp}
              WHERE run_id = ${run.run_id}`
            const committed = yield* commitEvents([
              ...pending.events.map((entry) => ({
                ...entry,
                event: { ...entry.event, applied_at: timestamp } satisfies ChatProjectionEvent
              })),
              {
                event: {
                  type: "run_activity",
                  run_id: run.run_id,
                  description: "",
                  target: { kind: RUN_ACTIVITY_TARGET.run }
                } satisfies ChatProjectionEvent,
                runId: run.run_id
              },
              {
                event: { type: "transcript_changed" } satisfies ChatProjectionEvent,
                runId: run.run_id
              },
              ...textEndEvents,
              ...replacedEvents,
              { event: assistantTextStart(nextAssistantMessageId), runId: run.run_id }
            ])
            yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
            return {
              _tag: "Continued",
              activeMessages: projection,
              assistantMessageId: nextAssistantMessageId,
              eventSequence: committed.headSequence,
              committed
            } satisfies ChatWriteFinishResult
          }

          const metadata = yield* decodeJsonWith(
            JsonObjectSchema,
            session.metadata ?? "{}",
            (cause) => fail("corrupt", "Session metadata is corrupt", cause)
          )
          const nextMetadata = { ...metadata }
          if (valid.lastInputTokens !== undefined) {
            if (valid.lastInputTokens === null || valid.lastInputTokens === 0)
              delete nextMetadata.last_input_tokens
            else nextMetadata.last_input_tokens = valid.lastInputTokens
          }
          const metadataJson = yield* encodeJsonWith(JsonObjectSchema, nextMetadata, (cause) =>
            fail("invalid", "Session metadata cannot be encoded", cause)
          )
          yield* sql`
            UPDATE sessions
            SET metadata = ${metadataJson},
                last_activity = ${turnRecencySql(sql, { sessionId: run.session_id, turnId: run.turn_id, at: timestamp })},
                has_unread = CASE WHEN ${readableConversationSql(sql)} AND EXISTS (
                  SELECT 1 FROM session_messages AS m
                  WHERE m.session_id = ${run.session_id}
                    AND ${messageTurnIdSql(sql, "m")} = ${run.turn_id}
                    AND m.role = ${ROLE.assistant}
                    AND ${conversationMessagePredicate(sql)}
                ) THEN 1 ELSE has_unread END
            WHERE session_id = ${run.session_id}`
          yield* sql`
            UPDATE chat_runs
            SET status = 'completed', stop_reason = ${valid.stopReason ?? null}, updated_at = ${timestamp},
                ended_at = ${timestamp}, error_code = NULL, error_message = NULL,
                metadata_json = json_set(metadata_json, '$.terminal_result', json(${JSON.stringify(valid.result ?? null)}))
            WHERE run_id = ${run.run_id}`
          if (valid.result !== undefined) yield* recordFinalRunUsage(sql, run.run_id)
          yield* sql`UPDATE chat_idempotency_keys SET status = 'completed', updated_at = ${timestamp}
            WHERE session_id = ${run.session_id} AND client_id = ${run.client_id}`
          const committed = yield* commitEvents([
            ...(recoveredTools.length === 0
              ? []
              : [
                  {
                    event: { type: "transcript_changed" } satisfies ChatProjectionEvent,
                    runId: run.run_id
                  }
                ]),
            ...textEndEvents,
            ...replacedEvents,
            {
              event: {
                type: "RUN_FINISHED",
                run_id: run.run_id,
                session_id: run.session_id,
                turn_id: run.turn_id,
                message_count: projection.length,
                ...runTotals(valid.usage, valid.lastInputTokens)
              } satisfies ChatProjectionEvent,
              runId: run.run_id
            }
          ])
          yield* appendRunSettledInTransaction(sql, sessionEvents, run.run_id)
          yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          const assistantContent =
            typeof assistantMessage.content === "string" ? assistantMessage.content : ""
          const assistantReply = isPrivateTextEnvelope(assistantMessage)
            ? visibleAssistantText(assistantMessage)
            : assistantContent
          const reply = valid.result?.text ?? assistantReply
          yield* settleRun(
            { sql, sessionEvents, chatEvents },
            { runId: run.run_id, now: timestamp, terminal: { status: "completed", result: reply } }
          )
          return { _tag: "Completed", committed } satisfies ChatWriteFinishResult
        })
      )
      .pipe(Effect.mapError(mapFailure("finish", { runId: valid.runId })))
  })
}

const cancelIds = (input: RunCancelTarget) => ({
  ...(input.runId === undefined ? {} : { runId: input.runId }),
  ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId })
})

export const makeChatTerminal = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">): Pick<
  ChatWriteStore["Service"],
  "finish" | "fail" | "requestCancel" | "cancel" | "recordLateOutcome"
> => {
  const sql = writer.sql
  const recordLateOutcome: ChatWriteStore["Service"]["recordLateOutcome"] = Effect.fn(
    function* (input) {
      const valid = yield* validateInput(
        Schema.Struct({ runId: Schema.NonEmptyString, result: RunTerminalResultSchema }),
        input,
        "finish"
      )
      const timestamp = DateTime.formatIso(yield* DateTime.now)
      yield* writer
        .transactInteractive(
          Effect.gen(function* () {
            const run = yield* loadRun(sql, valid.runId, "finish")
            if (!isTerminalRunStatus(run.status))
              return yield* writeError("finish", "invalid", "Late outcomes require a terminal Run")
            const existing = (yield* sql<{ readonly result: string | null }>`
              SELECT json_extract(metadata_json, '$.terminal_result') AS result
              FROM chat_runs WHERE run_id = ${valid.runId}`)[0]?.result
            const result = JSON.stringify(valid.result)
            if (existing !== null && existing !== undefined) {
              if (existing === result) return
              return yield* writeError(
                "finish",
                "terminal",
                "This Run already has a different final result"
              )
            }
            yield* sql`UPDATE chat_runs SET metadata_json = json_set(metadata_json,
                '$.terminal_result', json(${result}), '$.late_result_at', ${timestamp}), updated_at = ${timestamp}
              WHERE run_id = ${valid.runId}`
            yield* sql`UPDATE automation_runs SET result = ${valid.result.text} WHERE chat_run_id = ${valid.runId}`
            yield* recordFinalRunUsage(sql, valid.runId)
            const session = yield* sql`SELECT 1 FROM sessions WHERE session_id = ${run.session_id}`
            if (session.length > 0)
              yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          })
        )
        .pipe(Effect.mapError(mapFailure("finish", { runId: valid.runId })))
    }
  )

  const fail = Effect.fn("SqliteChatWriteStore.fail")(function* (input: ChatWriteFailInput) {
    const valid = yield* validateInput(failInputSchema, input, "fail")
    const timestamp = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadRun(sql, valid.runId, "fail")
          if (isTerminalRunStatus(run.status)) {
            return yield* writeError("fail", "terminal", "Chat run is already terminal", {
              sessionId: run.session_id,
              runId: run.run_id
            })
          }
          yield* requireReceiptForRun(sql, run, "fail")
          yield* rejectUncertainMutationTerminal(sql, run, "fail")
          const committed = yield* terminateRunInTransaction({
            sql,
            chatEvents,
            sessionEvents,
            run,
            operation: "fail",
            timestamp,
            kept: [],
            status: "error",
            stopReason: valid.code,
            errorCode: valid.code,
            errorMessage: valid.message,
            terminalEvent: {
              type: "RUN_ERROR",
              run_id: run.run_id,
              session_id: run.session_id,
              turn_id: run.turn_id,
              code: valid.code,
              message: valid.message
            },
            terminal: { status: "failed", error: valid.message }
          })
          return { committed }
        })
      )
      .pipe(Effect.mapError(mapFailure("fail", { runId: valid.runId })))
  })

  const requestCancel = Effect.fn("SqliteChatWriteStore.requestCancel")(function* (
    input: RunCancelTarget
  ) {
    yield* validateInput(RunCancelTargetSchema, input, "cancel")
    const timestamp = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadActiveRun(sql, input)
          yield* requireReceiptForRun(sql, run, "cancel")
          const fenced = yield* fenceRunCancellation({
            sql,
            sessionEvents,
            runId: run.run_id,
            now: timestamp
          })
          return {
            runId: run.run_id,
            sessionId: run.session_id,
            descendantRunIds: fenced.activeRunIds.filter((runId) => runId !== run.run_id)
          } satisfies ChatWriteCancelRequest
        })
      )
      .pipe(Effect.mapError(mapFailure("cancel", cancelIds(input))))
  })

  const cancel = Effect.fn("SqliteChatWriteStore.cancel")(function* (
    input: RunCancelTarget,
    kept: ReadonlyArray<StoredMessageEnvelope> = []
  ) {
    yield* validateInput(RunCancelTargetSchema, input, "cancel")
    const timestamp = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadActiveRun(sql, input)
          yield* requireReceiptForRun(sql, run, "cancel")
          const fenced = yield* fenceRunCancellation({
            sql,
            sessionEvents,
            runId: run.run_id,
            now: timestamp
          })
          const committed = yield* terminateRunInTransaction({
            sql,
            chatEvents,
            sessionEvents,
            run,
            operation: "cancel",
            timestamp,
            kept,
            status: "cancelled",
            stopReason: "cancelled",
            errorCode: null,
            errorMessage: null,
            terminalEvent: {
              type: "run_cancelled",
              run_id: run.run_id,
              session_id: run.session_id,
              turn_id: run.turn_id
            },
            terminal: { status: "cancelled" }
          })
          return {
            runId: run.run_id,
            sessionId: run.session_id,
            descendantRunIds: fenced.activeRunIds.filter((runId) => runId !== run.run_id),
            committed
          } satisfies ChatWriteCancelResult
        })
      )
      .pipe(Effect.mapError(mapFailure("cancel", cancelIds(input))))
  })

  return {
    finish: makeChatFinish({ writer, chatEvents, sessionEvents }),
    fail,
    requestCancel,
    cancel,
    recordLateOutcome
  }
}
