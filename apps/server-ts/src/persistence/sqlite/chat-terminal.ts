import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type { SqlClient } from "effect/unstable/sql"
import { ChatRunErrorCodeSchema } from "@arden-hq/protocol/effect/chat"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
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
import { decodeJson, encodeJson } from "./json.js"
import { fenceRunCancellation } from "./run-cause.js"
import { conversationMessagePredicate, messageTurnIdSql } from "./turns.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { outToolStatusList } from "./status-sets.js"
import { recordFinalRunUsage } from "./run-authority.js"
import { runTotals, textEnd } from "./recovery-finish.js"
import { settleTerminalToolsInTransaction } from "./tool-terminal.js"
import { takeChatEventsBeforeQueued } from "./chat-events.js"
import {
  hideFromActiveContext,
  mapFailure,
  readableConversationSql,
  turnTouchesRecencySql,
  validateInput,
  writeError
} from "./session-rows.js"
import {
  type ChatWriteCancelResult,
  ChatWriteConflictError,
  type ChatWriteFailInput,
  type ChatWriteFinishInput,
  type ChatWriteFinishResult,
  ChatWriteStore
} from "../chat/store.js"
import { type RunCancelTarget, RunCancelTargetSchema } from "../chat/send-contracts.js"
import {
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  visibleMessageCount
} from "../transcript/model.js"

interface SupersededRow {
  readonly seq: number
  readonly message_json: string
}

interface SupersededMessages {
  readonly active: ReadonlyArray<StoredMessageEnvelope>
  readonly answerIds: ReadonlyArray<string>
}

const supersedeMessagesInTransaction = Effect.fn("SqlitePersistence.supersedeMessages")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly messageIds: ReadonlyArray<string>
    readonly active: ReadonlyArray<StoredMessageEnvelope>
  }
) {
  if (input.messageIds.length === 0) return { active: input.active, answerIds: [] }
  const rows = yield* sql<SupersededRow>`
      SELECT seq, message_json FROM session_messages
      WHERE session_id = ${input.sessionId} AND message_id IN ${sql.in([...input.messageIds])}
      ORDER BY seq
    `
  const activeIds = new Set(input.active.map((message) => message.message_id))
  const marked: Array<StoredMessageEnvelope> = []
  const leftContext: Array<StoredMessageEnvelope> = []
  for (const row of rows) {
    const message = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json)
    if (message.superseded === true) continue
    const json = yield* encodeJson(StoredMessageEnvelopeSchema, { ...message, superseded: true })
    yield* sql`
        UPDATE session_messages SET message_json = ${json}, search_text = NULL
        WHERE session_id = ${input.sessionId} AND seq = ${row.seq}
      `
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
        WHERE session_id = ${input.sessionId}
      `
  }
  const gone = new Set(leftContext.map((message) => message.message_id))
  return {
    active: input.active.filter((message) => !gone.has(message.message_id)),
    answerIds: marked
      .filter((message) => message.role === ROLE.assistant)
      .map((message) => message.message_id)
  } satisfies SupersededMessages
})

const finishUsageSchema = Schema.Struct({
  prompt: Schema.Natural,
  completion: Schema.Natural,
  total: Schema.Natural,
  cache_read: Schema.Natural,
  cache_write: Schema.Natural,
  cost: Schema.optionalKey(Schema.Number)
})

const finishInputSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  messages: MessageListSchema,
  result: Schema.optionalKey(RunTerminalResultSchema),
  stopReason: Schema.optionalKey(Schema.NonEmptyString),
  usage: Schema.optionalKey(finishUsageSchema),
  lastInputTokens: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  terminalTextEnded: Schema.optionalKey(Schema.Boolean),
  supersededMessageIds: Schema.optionalKey(Schema.Array(Schema.NonEmptyString))
}).check(
  Schema.makeFilter((input) => {
    const issues: Array<Schema.FilterIssue> = []
    if (
      new Set(input.messages.map((message) => message.message_id)).size !== input.messages.length
    ) {
      issues.push({ path: ["messages"], issue: "message ids must be unique" })
    }
    return issues
  })
)

const makeChatFinish = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">) => {
  const sql = writer.sql
  const finish = Effect.fn("SqliteChatWriteStore.finish")(function* (input: ChatWriteFinishInput) {
    const valid = yield* validateInput(finishInputSchema, input, "finish")
    const now = yield* DateTime.now
    const timestamp = DateTime.formatIso(now)

    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadRun(sql, valid.runId, "finish")
          if (isTerminalRunStatus(run.status)) {
            return yield* writeError("finish", "terminal", "Chat run is already terminal", {
              sessionId: run.session_id,
              runId: run.run_id
            })
          }
          const session = yield* loadSession(sql, run.session_id, "finish")
          const activeMessages = yield* loadActiveMessages(sql, run.session_id, "finish")
          const appended = yield* historyTail(
            sql,
            { sessionId: run.session_id, runId: run.run_id },
            valid.messages,
            "finish"
          )
          const projectedAssistantMessages = valid.messages.filter(
            (message) =>
              message.message_id === run.assistant_message_id && message.role === ROLE.assistant
          )
          const transcript = yield* loadTranscriptEnvelopesById(
            sql,
            run.session_id,
            [...appended.map((message) => message.message_id), run.assistant_message_id],
            "finish"
          )
          const transcriptAssistantMessages = transcript.filter(
            (message) =>
              message.message_id === run.assistant_message_id && message.role === ROLE.assistant
          )
          const runAssistantMessage =
            projectedAssistantMessages[0] ?? transcriptAssistantMessages[0]
          if (
            projectedAssistantMessages.length > 1 ||
            transcriptAssistantMessages.length > 1 ||
            runAssistantMessage === undefined
          ) {
            return yield* writeError(
              "finish",
              "invalid",
              "Chat history must contain the run assistant message",
              {
                sessionId: run.session_id,
                runId: run.run_id
              }
            )
          }
          const assistantMessage =
            [...valid.messages].reverse().find((message) => message.role === ROLE.assistant) ??
            runAssistantMessage
          yield* requireReceiptForRun(sql, run, "finish")
          const pending = yield* loadPendingInTransaction(sql, run, "finish")
          const transcriptIds = new Set(transcript.map((message) => message.message_id))
          if (appended.some((message) => transcriptIds.has(message.message_id))) {
            return yield* writeError(
              "finish",
              "invalid",
              "Chat history cannot reorder transcript messages",
              {
                sessionId: run.session_id,
                runId: run.run_id
              }
            )
          }
          for (const message of appended) {
            if (message.role === ROLE.system) {
              return yield* writeError(
                "finish",
                "invalid",
                "Chat history cannot append system messages",
                {
                  sessionId: run.session_id,
                  runId: run.run_id
                }
              )
            }
          }
          if (
            pending.messages.some((message) =>
              valid.messages.some((known) => known.message_id === message.message_id)
            )
          ) {
            return yield* writeError(
              "finish",
              "invalid",
              "Chat history already contains a queued message",
              {
                sessionId: run.session_id,
                runId: run.run_id
              }
            )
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
          const superseded = yield* supersedeMessagesInTransaction(sql, {
            sessionId: run.session_id,
            messageIds: valid.supersededMessageIds ?? [],
            active: [
              ...activeMessages,
              ...(yield* appendMessagesInTransaction(
                sql,
                run.session_id,
                [...appended, ...recoveredTools, ...news, ...pending.messages],
                timestamp,
                "finish",
                run.turn_id
              ))
            ]
          }).pipe(
            Effect.mapError((cause) =>
              writeError("finish", "storage", "Could not mark the replaced answer", {
                sessionId: run.session_id,
                runId: run.run_id,
                cause
              })
            )
          )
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
          if (pending.messages.length > 0) {
            yield* markPendingIngested(sql, run, timestamp, "finish")
            yield* announceAnswers({ sql, sessionEvents, messages: pending.messages })
            const nextAssistantMessageId = yield* nextId
            const committed = yield* chatEvents
              .appendInTransaction({
                sessionId: run.session_id,
                events: [
                  ...pending.events,
                  {
                    event: { type: "transcript_changed" } satisfies ChatProjectionEvent,
                    runId: run.run_id
                  },
                  ...(valid.terminalTextEnded === true
                    ? []
                    : [
                        {
                          event: textEnd(
                            assistantMessage.message_id,
                            run.session_id,
                            assistantMessage.content
                          ),
                          runId: run.run_id
                        }
                      ]),
                  ...replacedEvents,
                  {
                    event: assistantTextStart(nextAssistantMessageId),
                    runId: run.run_id
                  }
                ]
              })
              .pipe(
                Effect.mapError((cause) =>
                  writeError("finish", "storage", "Could not continue the run after queued input", {
                    sessionId: run.session_id,
                    runId: run.run_id,
                    cause
                  })
                )
              )
            yield* sql`
            UPDATE chat_runs
            SET assistant_message_id = ${nextAssistantMessageId},
                updated_at = ${timestamp}
            WHERE run_id = ${run.run_id}
          `
            yield* setCheckpoint(
              sql,
              chatEvents,
              run.session_id,
              run.run_id,
              committed.headSequence,
              "finish"
            )
            yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
            return {
              _tag: "Continued",
              activeMessages: projection,
              assistantMessageId: nextAssistantMessageId,
              eventSequence: committed.headSequence,
              committed
            } satisfies ChatWriteFinishResult
          }

          const metadata = yield* decodeJson(JsonObjectSchema, session.metadata ?? "{}").pipe(
            Effect.mapError((cause) =>
              writeError("finish", "corrupt", "Session metadata is corrupt", {
                sessionId: run.session_id,
                runId: run.run_id,
                cause
              })
            )
          )
          const nextMetadata = { ...metadata }
          if (valid.lastInputTokens !== undefined) {
            if (valid.lastInputTokens === null || valid.lastInputTokens === 0) {
              delete nextMetadata.last_input_tokens
            } else {
              nextMetadata.last_input_tokens = valid.lastInputTokens
            }
          }
          const metadataJson = yield* encodeJson(JsonObjectSchema, nextMetadata).pipe(
            Effect.mapError((cause) =>
              writeError("finish", "invalid", "Session metadata cannot be encoded", {
                sessionId: run.session_id,
                runId: run.run_id,
                cause
              })
            )
          )
          yield* sql`
          UPDATE sessions
          SET metadata = ${metadataJson},
              last_activity = CASE
              WHEN ${turnTouchesRecencySql(sql, { sessionId: run.session_id, turnId: run.turn_id })}
              THEN ${timestamp} ELSE last_activity END,
              has_unread = CASE WHEN ${readableConversationSql(sql)} AND EXISTS (
                SELECT 1
                FROM session_messages AS m
                WHERE m.session_id = ${run.session_id}
                  AND ${messageTurnIdSql(sql, "m")} = ${run.turn_id}
                  AND m.role = ${ROLE.assistant}
                  AND ${conversationMessagePredicate(sql)}
              ) THEN 1 ELSE has_unread END
          WHERE session_id = ${run.session_id}
        `

          const terminalResultJson = JSON.stringify(valid.result ?? null)

          const committed = yield* chatEvents
            .appendInTransaction({
              sessionId: run.session_id,
              events: [
                ...(recoveredTools.length === 0
                  ? []
                  : [
                      {
                        event: { type: "transcript_changed" } satisfies ChatProjectionEvent,
                        runId: run.run_id
                      }
                    ]),
                ...(valid.terminalTextEnded === true
                  ? []
                  : [
                      {
                        event: textEnd(
                          assistantMessage.message_id,
                          run.session_id,
                          assistantMessage.content
                        ),
                        runId: run.run_id
                      }
                    ]),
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
              ]
            })
            .pipe(
              Effect.mapError((cause) =>
                writeError("finish", "storage", "Could not commit terminal events", {
                  sessionId: run.session_id,
                  runId: run.run_id,
                  cause
                })
              )
            )
          yield* sql`
          UPDATE chat_runs
          SET status = 'completed', stop_reason = ${valid.stopReason ?? null}, updated_at = ${timestamp},
              ended_at = ${timestamp}, error_code = NULL, error_message = NULL,
              metadata_json = json_set(
                metadata_json,
                '$.terminal_result',
                json(${terminalResultJson})
              )
          WHERE run_id = ${run.run_id}
        `
          if (valid.result !== undefined) yield* recordFinalRunUsage(sql, run.run_id)
          yield* sql`
          UPDATE chat_idempotency_keys
          SET status = 'completed', updated_at = ${timestamp}
          WHERE session_id = ${run.session_id} AND client_id = ${run.client_id}
        `
          yield* setCheckpoint(
            sql,
            chatEvents,
            run.session_id,
            run.run_id,
            committed.headSequence,
            "finish"
          )
          yield* appendRunSettledInTransaction(sql, sessionEvents, run.run_id)
          yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          const reply = typeof assistantMessage.content === "string" ? assistantMessage.content : ""
          yield* settleRun(
            { sql, sessionEvents, chatEvents },
            { runId: run.run_id, now: timestamp, terminal: { status: "completed", result: reply } }
          )
          return {
            _tag: "Completed",
            committed
          } satisfies ChatWriteFinishResult
        })
      )
      .pipe(Effect.mapError(mapFailure("finish", { runId: valid.runId })))
  })
  return finish
}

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
    SELECT 1 AS present
    FROM tool_calls AS call
    WHERE call.run_id = ${run.run_id}
      AND call.status IN ${outToolStatusList}
      AND call.changes_state = 1
    LIMIT 1
  `.pipe(
    Effect.mapError((cause) =>
      writeError(operation, "storage", "Could not inspect unresolved tool work", {
        sessionId: run.session_id,
        runId: run.run_id,
        cause
      })
    )
  )
  if (rows.length > 0) {
    return yield* new ChatWriteConflictError({
      sessionId: run.session_id,
      clientId: run.client_id,
      message: "Resolve the state-changing tool outcome before stopping this run"
    })
  }
})

const failInputSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  code: ChatRunErrorCodeSchema,
  message: Schema.NonEmptyString
})

const makeChatFail = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">) => {
  const sql = writer.sql
  const fail = Effect.fn("SqliteChatWriteStore.fail")(function* (input: ChatWriteFailInput) {
    const valid = yield* validateInput(failInputSchema, input, "fail")
    const now = yield* DateTime.now
    const timestamp = DateTime.formatIso(now)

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
          const pending = yield* loadPendingInTransaction(sql, run, "fail")
          const activeMessages = yield* loadActiveMessages(sql, run.session_id, "fail")
          const recoveredTools = yield* settleTerminalToolsInTransaction(sql, {
            ending: "run_ended",
            operation: "fail",
            sessionId: run.session_id,
            runId: run.run_id,
            turnId: run.turn_id,
            terminalAt: timestamp,
            activeMessages,
            appendedMessages: [],
            sessionEvents
          })
          const terminalMessages = [...recoveredTools, ...pending.messages]
          if (terminalMessages.length > 0) {
            yield* appendMessagesInTransaction(
              sql,
              run.session_id,
              terminalMessages,
              timestamp,
              "fail",
              run.turn_id
            )
            yield* announceAnswers({ sql, sessionEvents, messages: pending.messages })
          }
          const committed = yield* chatEvents
            .appendInTransaction({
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
                {
                  event: textEnd(run.assistant_message_id, run.session_id, undefined),
                  runId: run.run_id
                },
                {
                  event: {
                    type: "RUN_ERROR",
                    run_id: run.run_id,
                    session_id: run.session_id,
                    turn_id: run.turn_id,
                    code: valid.code,
                    message: valid.message
                  } satisfies ChatProjectionEvent,
                  runId: run.run_id
                }
              ]
            })
            .pipe(
              Effect.mapError((cause) =>
                writeError("fail", "storage", "Could not commit terminal events", {
                  sessionId: run.session_id,
                  runId: run.run_id,
                  cause
                })
              )
            )
          yield* sql`
        UPDATE chat_runs
        SET status = 'error', stop_reason = ${valid.code}, updated_at = ${timestamp},
            ended_at = ${timestamp},
            error_code = ${valid.code}, error_message = ${valid.message}
        WHERE run_id = ${run.run_id}
      `
          yield* sql`
        UPDATE sessions
        SET last_activity = CASE
              WHEN ${turnTouchesRecencySql(sql, { sessionId: run.session_id, turnId: run.turn_id })}
              THEN ${timestamp} ELSE last_activity END
        WHERE session_id = ${run.session_id}
      `
          yield* sql`
        UPDATE chat_idempotency_keys
        SET status = 'error', updated_at = ${timestamp}
        WHERE session_id = ${run.session_id}
          AND (client_id = ${run.client_id} OR (run_id = ${run.run_id} AND status = 'queued'))
      `
          yield* setCheckpoint(
            sql,
            chatEvents,
            run.session_id,
            run.run_id,
            committed.headSequence,
            "fail"
          )
          yield* appendRunSettledInTransaction(sql, sessionEvents, run.run_id)
          yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          yield* settleRun(
            { sql, sessionEvents, chatEvents },
            {
              runId: run.run_id,
              now: timestamp,
              terminal: { status: "failed", error: valid.message }
            }
          )
          return { committed }
        })
      )
      .pipe(Effect.mapError(mapFailure("fail", { runId: valid.runId })))
  })
  return fail
}

export const makeChatTerminal = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">): Pick<
  ChatWriteStore["Service"],
  "finish" | "fail" | "cancel" | "recordLateOutcome"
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
            const rows = yield* sql<{ readonly result: string | null }>`
        SELECT json_extract(metadata_json, '$.terminal_result') AS result FROM chat_runs WHERE run_id = ${valid.runId}
      `
            const result = JSON.stringify(valid.result)
            if (rows[0]?.result !== null && rows[0]?.result !== undefined) {
              if (rows[0].result === result) return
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

  const finish = makeChatFinish({ writer, chatEvents, sessionEvents })
  const fail = makeChatFail({ writer, chatEvents, sessionEvents })
  const cancel = Effect.fn("SqliteChatWriteStore.cancel")(function* (input: RunCancelTarget) {
    yield* validateInput(RunCancelTargetSchema, input, "cancel")
    const target = input
    const now = yield* DateTime.now
    const timestamp = DateTime.formatIso(now)

    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadActiveRun(sql, target)
          yield* requireReceiptForRun(sql, run, "cancel")
          const fenced = yield* fenceRunCancellation({
            sql,
            sessionEvents,
            runId: run.run_id,
            now: timestamp
          })
          const pending = yield* loadPendingInTransaction(sql, run, "cancel")
          const activeMessages = yield* loadActiveMessages(sql, run.session_id, "cancel")
          const recoveredTools = yield* settleTerminalToolsInTransaction(sql, {
            ending: "run_ended",
            operation: "cancel",
            sessionId: run.session_id,
            runId: run.run_id,
            turnId: run.turn_id,
            terminalAt: timestamp,
            activeMessages,
            appendedMessages: [],
            sessionEvents
          })
          const terminalMessages = [...recoveredTools, ...pending.messages]
          if (terminalMessages.length > 0) {
            yield* appendMessagesInTransaction(
              sql,
              run.session_id,
              terminalMessages,
              timestamp,
              "cancel",
              run.turn_id
            )
            yield* announceAnswers({ sql, sessionEvents, messages: pending.messages })
          }
          const committed = yield* chatEvents
            .appendInTransaction({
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
                {
                  event: textEnd(run.assistant_message_id, run.session_id, undefined),
                  runId: run.run_id
                },
                {
                  event: {
                    type: "run_cancelled",
                    run_id: run.run_id,
                    session_id: run.session_id,
                    turn_id: run.turn_id
                  } satisfies ChatProjectionEvent,
                  runId: run.run_id
                }
              ]
            })
            .pipe(
              Effect.mapError((cause) =>
                writeError("cancel", "storage", "Could not commit cancellation", {
                  sessionId: run.session_id,
                  runId: run.run_id,
                  cause
                })
              )
            )
          yield* sql`
        UPDATE chat_runs
        SET status = 'cancelled', stop_reason = 'cancelled', updated_at = ${timestamp},
            ended_at = ${timestamp}, error_code = NULL, error_message = NULL
        WHERE run_id = ${run.run_id}
      `
          yield* sql`
        UPDATE sessions
        SET last_activity = CASE
              WHEN ${turnTouchesRecencySql(sql, { sessionId: run.session_id, turnId: run.turn_id })}
              THEN ${timestamp} ELSE last_activity END
        WHERE session_id = ${run.session_id}
      `
          yield* sql`
        UPDATE chat_idempotency_keys
        SET status = 'cancelled', updated_at = ${timestamp}
        WHERE session_id = ${run.session_id}
          AND (client_id = ${run.client_id} OR (run_id = ${run.run_id} AND status = 'queued'))
      `
          yield* setCheckpoint(
            sql,
            chatEvents,
            run.session_id,
            run.run_id,
            committed.headSequence,
            "cancel"
          )
          yield* appendRunSettledInTransaction(sql, sessionEvents, run.run_id)
          yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          yield* settleRun(
            { sql, sessionEvents, chatEvents },
            { runId: run.run_id, now: timestamp, terminal: { status: "cancelled" } }
          )
          return {
            runId: run.run_id,
            sessionId: run.session_id,
            descendantRunIds: fenced.activeRunIds.filter((runId) => runId !== run.run_id),
            committed
          } satisfies ChatWriteCancelResult
        })
      )
      .pipe(
        Effect.mapError(
          mapFailure("cancel", {
            ...(target.runId === undefined ? {} : { runId: target.runId }),
            ...(target.sessionId === undefined ? {} : { sessionId: target.sessionId })
          })
        )
      )
  })

  return { finish, fail, cancel, recordLateOutcome }
}
