import type { ChatProjectionEvent } from "@arden-hq/protocol"
import { AUTOMATION_CONTEXT_MODE } from "@arden-hq/protocol/automations"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { isActiveRunStatus, isForegroundRunStatus } from "@arden-hq/protocol/runs"
import { isConversationalInput } from "@arden-hq/loop"
import { readHeadSequence } from "@arden-hq/journal/effect"

import type { ChatRules } from "../chat/rules.js"
import type { IntelligenceSettingsStore, LimitSettingsStore } from "../settings/store.js"
import type { ModelCatalog } from "../../models/catalog.js"
import type { PersistenceDeps } from "./deps.js"
import {
  CHAT_WRITE_STORED,
  type ChatWriteCheckpointInput,
  type ChatWriteReceiveInput,
  type ChatWriteResume,
  ChatWriteStore
} from "../chat/store.js"
import { RunCancelTargetSchema } from "../chat/send-contracts.js"
import { StoredRunUsageSchema } from "../runs/stored-result.js"
import { activeRunStatusList, STORED_RUN_STATUS } from "./status-sets.js"
import { admissionContext, type AdmissionDeps, admissionGate } from "./chat-admission-gate.js"
import { admissionMessage, admissionStart } from "./chat-admission-message.js"
import {
  admitModelRequest,
  executionBudgetExpired,
  readExecutionBudget
} from "./execution-budgets.js"
import { appendChatEventsInTransaction, findChatEvents, lookError } from "./chat-events.js"
import {
  appendedHistoryTail,
  appendMessagesInTransaction,
  hasToolIntent,
  historyTail,
  loadActiveMessages,
  loadLastActiveMessageFor,
  loadMintedMessageIds,
  loadSession,
  MessageListSchema,
  rejectTranscriptIds,
  schedulingForSession,
  sessionTreeRoot
} from "./chat-transcript.js"
import { assertRunModelAuthority } from "./run-context.js"
import {
  automationLimitPercent,
  type PlanReading,
  QUOTA_DECISION,
  quotaDecision,
  quotaLimits
} from "../../models/plan-limits.js"
import { awaitingApproval, quotaPaused } from "./run-wait.js"
import { completedRunReply } from "./run-ending.js"
import { interruptStrandedChatRuns } from "./recovery.js"
import { iso } from "../../runtime/clock.js"
import { loadRunStreamedMessages } from "./recovery-finish.js"
import { makeAgentSpawner } from "./chat-agent-spawn.js"
import {
  announceAnswers,
  loadPendingInTransaction,
  loadRun,
  makeChatQueue,
  markPendingIngested,
  requireReceiptForRun,
  runAutomationContextMode,
  runAutomationOrigin,
  runOutputSchema,
  setCheckpoint
} from "./chat-queue.js"
import { makeChatTerminal } from "./chat-terminal.js"
import { noApprovalForRun } from "./permissions.js"
import { parkRunForQuota, runQuotaClass } from "./settings-document.js"
import { recordMemoryContextInTransaction, recordModelRunUsage } from "./run-authority.js"
import { runOwnsLiveWork } from "./run-liveness.js"
import { fenceRunCancellation, scriptOwnsRun } from "./run-cause.js"
import { staleStreamedIds } from "../transcript/minted-ids.js"
import { mapFailure, turnTouchesRecencySql, validateInput, writeError } from "./session-rows.js"
import { StoredMessageEnvelopeSchema } from "../transcript/model.js"

const checkpointInputSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  completionMessageId: Schema.optionalKey(Schema.NonEmptyString),
  messages: Schema.Array(Schema.Struct({ message_id: Schema.NonEmptyString })),
  appendFrom: Schema.optionalKey(
    Schema.Struct({
      contextGeneration: Schema.Natural,
      activeCount: Schema.Natural,
      lastMessage: Schema.NullOr(StoredMessageEnvelopeSchema)
    })
  ),
  eventSequence: Schema.optionalKey(Schema.Natural),
  lastInputTokens: Schema.optionalKey(Schema.Natural)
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

const makeChatCheckpoint = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">) => {
  const sql = writer.sql
  const peekPendingInput = Effect.fn("SqliteChatWriteStore.peekPendingInput")(function* (
    runId: string
  ) {
    return yield* writer
      .snapshot(
        Effect.gen(function* () {
          const run = yield* loadRun(writer.reader, runId, "drain")
          if (!isForegroundRunStatus(run.status)) return false
          const pending = yield* loadPendingInTransaction(writer.reader, run, "drain")
          return pending.messages.some(isConversationalInput)
        })
      )
      .pipe(Effect.mapError(mapFailure("drain", { runId })))
  })
  const drainPending = Effect.fn("SqliteChatWriteStore.drainPending")(function* (
    runIdInput: string
  ) {
    const runId = yield* validateInput(Schema.NonEmptyString, runIdInput, "drain")
    const now = yield* DateTime.now
    const timestamp = DateTime.formatIso(now)

    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadRun(sql, runId, "drain")
          if (!isForegroundRunStatus(run.status)) {
            return []
          }
          const pending = yield* loadPendingInTransaction(sql, run, "drain")
          const look =
            run.automation_context_mode === AUTOMATION_CONTEXT_MODE.fresh
              ? undefined
              : yield* findChatEvents(sql, { sessionId: run.session_id, now }).pipe(
                  Effect.mapError(lookError("drain", run.session_id))
                )
          const news = look?.batch === undefined ? undefined : look
          if (pending.events.length === 0 && news === undefined) {
            return pending.messages
          }
          if (hasToolIntent(yield* loadLastActiveMessageFor(sql, run.session_id, "drain"))) {
            return []
          }
          if (news !== undefined) {
            yield* appendChatEventsInTransaction(sql, {
              sessionId: run.session_id,
              look: news,
              now,
              operation: "drain",
              turnId: run.turn_id
            })
          }
          const applied = pending.messages.map((message) => ({ ...message, applied_at: timestamp }))
          yield* appendMessagesInTransaction(
            sql,
            run.session_id,
            applied,
            timestamp,
            "drain",
            run.turn_id
          )
          yield* markPendingIngested(sql, run, timestamp, "drain")
          const committed = yield* chatEvents
            .appendInTransaction({
              sessionId: run.session_id,
              events: [
                ...pending.events.map((entry) => ({
                  ...entry,
                  event: { ...entry.event, applied_at: timestamp } satisfies ChatProjectionEvent
                })),
                {
                  event: { type: "transcript_changed" } satisfies ChatProjectionEvent,
                  runId: run.run_id
                }
              ]
            })
            .pipe(
              Effect.mapError((cause) =>
                writeError("drain", "storage", "Could not commit pending-message events", {
                  sessionId: run.session_id,
                  runId: run.run_id,
                  cause
                })
              )
            )
          yield* setCheckpoint(
            sql,
            chatEvents,
            run.session_id,
            run.run_id,
            committed.headSequence,
            "drain"
          )
          yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          yield* announceAnswers({ sql, sessionEvents, messages: applied })
          return news?.batch === undefined ? applied : [news.batch.message, ...applied]
        })
      )
      .pipe(Effect.mapError(mapFailure("drain", { runId })))
  })

  const checkpoint = Effect.fn("SqliteChatWriteStore.checkpoint")(function* (
    input: ChatWriteCheckpointInput
  ) {
    const valid = yield* validateInput(checkpointInputSchema, input, "checkpoint")
    const now = yield* DateTime.now
    const timestamp = DateTime.formatIso(now)

    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const run = yield* loadRun(sql, valid.runId, "checkpoint")
          if (!isActiveRunStatus(run.status)) {
            return yield* writeError("checkpoint", "invalid", "Chat run is not active", {
              sessionId: run.session_id,
              runId: run.run_id
            })
          }
          const tail =
            valid.appendFrom === undefined
              ? yield* historyTail(
                  sql,
                  { sessionId: run.session_id, runId: run.run_id },
                  input.messages,
                  "checkpoint"
                )
              : yield* appendedHistoryTail(
                  sql,
                  { sessionId: run.session_id, runId: run.run_id },
                  valid.appendFrom,
                  input.messages
                )
          const appended = yield* validateInput(MessageListSchema, tail, "checkpoint")
          yield* rejectTranscriptIds(sql, run, appended, "checkpoint")
          if (appended.some((message) => message.role === ROLE.system)) {
            return yield* writeError(
              "checkpoint",
              "invalid",
              "Chat history cannot append system messages",
              {
                sessionId: run.session_id,
                runId: run.run_id
              }
            )
          }
          const checkpointRows =
            valid.eventSequence === undefined
              ? []
              : yield* sql<{ readonly checkpoint_seq: number }>`
              SELECT checkpoint_seq
              FROM session_event_checkpoints
              WHERE session_id = ${run.session_id}
              LIMIT 1
            `
          const nextCheckpoint = valid.eventSequence ?? 0
          const advancesCheckpoint =
            valid.eventSequence !== undefined &&
            nextCheckpoint > (checkpointRows[0]?.checkpoint_seq ?? 0)
          yield* appendMessagesInTransaction(
            sql,
            run.session_id,
            appended,
            timestamp,
            "checkpoint",
            run.turn_id
          )
          if (valid.completionMessageId !== undefined) {
            const last =
              appended.at(-1) ??
              (yield* loadLastActiveMessageFor(sql, run.session_id, "checkpoint"))
            if (
              last?.message_id !== valid.completionMessageId ||
              (last.role !== ROLE.tool && (last.role !== ROLE.assistant || hasToolIntent(last)))
            ) {
              return yield* writeError(
                "checkpoint",
                "invalid",
                "Completion must identify the final assistant or turn-ending tool checkpoint tail",
                { runId: run.run_id }
              )
            }
            yield* sql`UPDATE chat_runs SET completion_message_id = ${valid.completionMessageId}
              WHERE run_id = ${run.run_id}`
          }
          if (appended.length === 0 && advancesCheckpoint) {
            yield* sql`
            UPDATE sessions
            SET last_activity = CASE
              WHEN ${turnTouchesRecencySql(sql, { sessionId: run.session_id, turnId: run.turn_id })}
              THEN ${timestamp} ELSE last_activity END
            WHERE session_id = ${run.session_id}
          `
          }
          if (valid.lastInputTokens !== undefined && valid.lastInputTokens > 0) {
            yield* sql`
            UPDATE sessions
            SET metadata = json_set(COALESCE(metadata, '{}'), '$.last_input_tokens', ${valid.lastInputTokens})
            WHERE session_id = ${run.session_id}
          `.pipe(
              Effect.mapError((cause) =>
                writeError("checkpoint", "storage", "Could not update session context usage", {
                  sessionId: run.session_id,
                  runId: run.run_id,
                  cause
                })
              )
            )
          }
          if (advancesCheckpoint) {
            yield* setCheckpoint(
              sql,
              chatEvents,
              run.session_id,
              run.run_id,
              nextCheckpoint,
              "checkpoint"
            )
          }
          if (appended.length > 0 || advancesCheckpoint) {
            yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          }
          const state = yield* sql<{
            readonly context_generation: number
            readonly active_message_count: number
          }>`
            SELECT context_generation, active_message_count FROM sessions
            WHERE session_id = ${run.session_id}
          `
          const current = state[0]
          if (current === undefined) {
            return yield* writeError("checkpoint", "invalid", "Chat session no longer exists", {
              runId: run.run_id
            })
          }
          return {
            contextGeneration: current.context_generation,
            activeCount: current.active_message_count,
            lastMessage:
              (yield* loadLastActiveMessageFor(sql, run.session_id, "checkpoint")) ?? null
          }
        })
      )
      .pipe(Effect.mapError(mapFailure("checkpoint", { runId: valid.runId })))
  })

  return { drainPending, peekPendingInput, checkpoint }
}

const makeChatRecovery = ({
  writer,
  chatEvents,
  sessionEvents,
  intelligence
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents"> & {
  readonly intelligence: IntelligenceSettingsStore["Service"]
}) => {
  const sql = writer.sql
  const interruptStranded = Effect.fn("SqliteChatWriteStore.interruptStranded")(function* (input: {
    readonly ownedRunIds: ReadonlyArray<string>
  }) {
    return yield* interruptStrandedChatRuns({
      writer,
      chatEvents,
      sessionEvents,
      ownedRunIds: input.ownedRunIds
    }).pipe(Effect.mapError(mapFailure("interrupt_stranded")))
  })

  const sideRunsAwaitingApproval = Effect.fn("SqliteChatWriteStore.sideRunsAwaitingApproval")(
    function* () {
      const rows = yield* sql<{ readonly run_id: string }>`SELECT DISTINCT run.run_id
        FROM chat_runs run JOIN pending_approvals approval ON approval.run_id = run.run_id
        WHERE run.status = 'pending' AND approval.delivery_mode = 'pause'
          AND approval.status = 'pending' AND approval.kind = 'tool_approval'
        ORDER BY run.run_id`.pipe(
        Effect.mapError((cause) =>
          writeError("interrupt_stranded", "storage", "Could not list older Side chat approvals", {
            cause
          })
        )
      )
      const scoped = yield* Effect.forEach(rows, (row) =>
        noApprovalForRun(sql, row.run_id).pipe(
          Effect.map((noApproval) => (noApproval ? row.run_id : undefined)),
          Effect.mapError((cause) =>
            writeError("interrupt_stranded", "storage", "Could not inspect Side chat approval", {
              runId: row.run_id,
              cause
            })
          )
        )
      )
      return scoped.filter((runId): runId is string => runId !== undefined)
    }
  )

  const listResumable = Effect.fn("SqliteChatWriteStore.listResumable")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{ readonly run_id: string }>`
      SELECT run.run_id
      FROM chat_runs AS run
      -- The first line repeats idx_chat_runs_active's own condition, so SQLite
      -- reads that short list of unfinished runs instead of every run.
      WHERE run.status IN ${activeRunStatusList} AND run.status = 'pending'
        AND NOT ${quotaPaused(sql, sql`run.metadata_json`, now)}
        AND NOT ${awaitingApproval(sql, sql`run.run_id`)}
      ORDER BY run.updated_at, run.started_at, run.run_id
    `.pipe(
      Effect.mapError((cause) =>
        writeError("list_resumable", "storage", "Could not list resumable Chat runs", { cause })
      )
    )
    return rows.map((row) => row.run_id)
  })

  const claimResume = Effect.fn("SqliteChatWriteStore.claimResume")(function* (runIdInput: string) {
    const runId = yield* validateInput(Schema.NonEmptyString, runIdInput, "claim_resume")
    const controls = yield* intelligence
      .settings()
      .pipe(
        Effect.mapError((cause) =>
          writeError("claim_resume", "storage", "Could not read agent settings", { runId, cause })
        )
      )
    const timestamp = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const run = yield* loadRun(sql, runId, "claim_resume")
          if (run.status !== STORED_RUN_STATUS.pending) return null
          const automation = yield* runAutomationOrigin(run, "claim_resume")
          const automationContextMode = yield* runAutomationContextMode(run, "claim_resume")
          const outputSchema = yield* runOutputSchema(run, "claim_resume")
          const unresolved = yield* sql<{ readonly present: number }>`
        SELECT ${awaitingApproval(sql, sql`${run.run_id}`)} AS present
      `.pipe(
            Effect.mapError((cause) =>
              writeError("claim_resume", "storage", "Could not inspect pending tool decisions", {
                runId: run.run_id,
                sessionId: run.session_id,
                cause
              })
            )
          )
          if (unresolved[0]?.present === 1) return null
          yield* requireReceiptForRun(sql, run, "claim_resume")
          const session = yield* loadSession(sql, run.session_id, "claim_resume")
          const scheduling = yield* schedulingForSession(
            sql,
            session.session_id,
            session.session_type,
            controls.maxConcurrentAgents,
            "claim_resume"
          )
          const activeMessages = yield* loadActiveMessages(sql, run.session_id, "claim_resume")
          if (yield* scriptOwnsRun(sql, run.run_id)) return null
          if ((yield* completedRunReply(sql, run.run_id, activeMessages)) !== undefined) {
            return yield* writeError(
              "claim_resume",
              "corrupt",
              "Resumable Chat run already holds its final assistant message",
              { runId: run.run_id, sessionId: run.session_id }
            )
          }

          const claimed = yield* sql<{ readonly run_id: string }>`
        UPDATE chat_runs
        SET status = 'running', stop_reason = NULL, updated_at = ${timestamp},
            ended_at = NULL, error_code = NULL, error_message = NULL,
            metadata_json = json_remove(metadata_json, '$.quota_pause')
        WHERE run_id = ${run.run_id} AND status = 'pending'
          AND NOT ${executionBudgetExpired(sql, sql`metadata_json`)}
          AND NOT ${quotaPaused(sql, sql`metadata_json`, timestamp)}
        RETURNING run_id
      `.pipe(
            Effect.mapError((cause) =>
              writeError("claim_resume", "storage", "Could not claim paused Chat run", {
                runId: run.run_id,
                sessionId: run.session_id,
                cause
              })
            )
          )
          if (claimed.length !== 1) return null
          yield* sql`
        UPDATE chat_idempotency_keys
        SET status = 'running', updated_at = ${timestamp}
        WHERE run_id = ${run.run_id} AND client_id = ${run.client_id}
      `
          yield* sql`
        UPDATE sessions
        SET last_activity = ${timestamp}
        WHERE session_id = ${run.session_id}
      `
          const resumed = yield* chatEvents.appendInTransaction({
            sessionId: run.session_id,
            events: [
              {
                runId: run.run_id,
                event: {
                  type: "thinking",
                  run_id: run.run_id,
                  session_id: run.session_id,
                  status: "Continuing saved work"
                }
              }
            ]
          })
          yield* setCheckpoint(
            sql,
            chatEvents,
            run.session_id,
            run.run_id,
            resumed.headSequence,
            "claim_resume"
          )
          const mintedMessageIds = yield* loadMintedMessageIds(
            sql,
            run.session_id,
            run.turn_id,
            "claim_resume"
          )
          const assistantMessagePersisted = mintedMessageIds.includes(run.assistant_message_id)
          const { started } = yield* loadRunStreamedMessages(sql, run.session_id, run.run_id).pipe(
            Effect.mapError((cause) =>
              writeError("claim_resume", "storage", "Could not load the run's streamed messages", {
                runId: run.run_id,
                sessionId: run.session_id,
                cause
              })
            )
          )
          const staleIds = [
            ...new Set([
              ...(assistantMessagePersisted ? [] : [run.assistant_message_id]),
              ...staleStreamedIds(new Set(mintedMessageIds), started)
            ])
          ]
          const reset =
            staleIds.length === 0
              ? null
              : yield* chatEvents
                  .appendInTransaction({
                    sessionId: run.session_id,
                    events: [
                      {
                        event: {
                          type: "model_response_reset",
                          message_ids: staleIds,
                          tool_call_ids: []
                        } satisfies ChatProjectionEvent,
                        runId: run.run_id
                      }
                    ]
                  })
                  .pipe(
                    Effect.mapError((cause) =>
                      writeError(
                        "claim_resume",
                        "storage",
                        "Could not reset the resumed assistant message",
                        { runId: run.run_id, sessionId: run.session_id, cause }
                      )
                    )
                  )
          if (reset !== null) {
            yield* setCheckpoint(
              sql,
              chatEvents,
              run.session_id,
              run.run_id,
              reset.headSequence,
              "claim_resume"
            )
          }
          const head = yield* readHeadSequence(sql, run.session_id).pipe(
            Effect.mapError((cause) =>
              writeError("claim_resume", "storage", "Could not load Chat event head", {
                runId: run.run_id,
                sessionId: run.session_id,
                cause
              })
            )
          )
          yield* sessionEvents.appendInTransaction("session_activity", run.session_id)
          return {
            runId: run.run_id,
            sessionId: run.session_id,
            assistantMessageId: run.assistant_message_id,
            mintedMessageIds,
            model: run.model_id,
            reasoningEffort: run.reasoning_effort,
            approvalMode: run.approval_mode,
            outputSchema,
            automation,
            automationContextMode,
            turnId: run.turn_id,
            activeMessages,
            eventSequence: head ?? run.last_seq ?? 0,
            scheduling
          } satisfies ChatWriteResume
        })
      )
      .pipe(Effect.mapError(mapFailure("claim_resume", { runId })))
  })

  return { interruptStranded, sideRunsAwaitingApproval, listResumable, claimResume }
}

const makeChatAdmission = ({
  writer,
  chatEvents,
  sessionEvents,
  catalog,
  intelligence,
  limits,
  rules
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents"> & {
  readonly catalog: ModelCatalog["Service"]
  readonly intelligence: IntelligenceSettingsStore["Service"]
  readonly limits: LimitSettingsStore["Service"]
  readonly rules: ChatRules["Service"]
}) => {
  const sql = writer.sql
  const deps: AdmissionDeps = {
    sql,
    chatEvents,
    sessionEvents,
    catalog,
    intelligence,
    limits,
    rules
  }
  const prepareReceive = Effect.fn("SqliteChatWriteStore.prepareReceive")(function* (
    input: ChatWriteReceiveInput
  ) {
    const context = yield* admissionContext(deps, input)
    const { valid } = context

    const admit = Effect.gen(function* () {
      const gate = yield* admissionGate({ ...context, ...deps })
      if ("done" in gate) return gate.done
      const message = yield* admissionMessage({ ...context, ...deps, ...gate.values })
      if ("done" in message) return message.done
      return yield* admissionStart({ ...context, ...deps, ...gate.values, ...message.values })
    })
    return writer
      .transactInteractive(admit)
      .pipe(Effect.mapError(mapFailure("start", { sessionId: valid.sessionId })))
  })

  const receive: ChatWriteStore["Service"]["receive"] = (input) =>
    prepareReceive(input).pipe(Effect.flatten)

  return {
    prepareReceive,
    receive,
    start: (input: Parameters<ChatWriteStore["Service"]["start"]>[0]) =>
      receive({ ...input, wake: true }).pipe(
        Effect.flatMap((result) =>
          result._tag === CHAT_WRITE_STORED.stored
            ? Effect.die("A waking admission cannot store an idle message")
            : Effect.succeed(result)
        )
      )
  }
}

const makeStopEndedWork = ({
  writer,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "sessionEvents">) => {
  const sql = writer.sql
  const stopEndedWork: ChatWriteStore["Service"]["stopEndedWork"] = Effect.fn(
    "SqliteChatWriteStore.stopEndedWork"
  )(function* (input) {
    yield* validateInput(RunCancelTargetSchema, input, "cancel")
    const now = DateTime.formatIso(yield* DateTime.now)
    const target =
      input.runId !== undefined
        ? sql`run_id = ${input.runId}`
        : sql`session_id = ${input.sessionId}`
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const ended = yield* sql<{ readonly run_id: string }>`
            SELECT run_id FROM chat_runs
            WHERE ${target} AND status NOT IN ${activeRunStatusList}
              AND ${runOwnsLiveWork(sql, sql`chat_runs.run_id`)}
            ORDER BY run_id`
          const descendantRunIds: Array<string> = []
          for (const run of ended) {
            const fenced = yield* fenceRunCancellation({
              sql,
              sessionEvents,
              runId: run.run_id,
              now
            })
            descendantRunIds.push(...fenced.activeRunIds)
          }
          return { runIds: ended.map((run) => run.run_id), descendantRunIds }
        })
      )
      .pipe(
        Effect.mapError(
          mapFailure("cancel", {
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId })
          })
        )
      )
  })
  return { stopEndedWork }
}

const makeChatWriteStore = ({
  writer,
  chatEvents,
  sessionEvents,
  catalog,
  intelligence,
  limits,
  rules
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents"> & {
  readonly catalog: ModelCatalog["Service"]
  readonly intelligence: IntelligenceSettingsStore["Service"]
  readonly limits: LimitSettingsStore["Service"]
  readonly rules: ChatRules["Service"]
}) => {
  const sql = writer.sql
  const recordModelUsage: ChatWriteStore["Service"]["recordModelUsage"] = Effect.fn(
    function* (input) {
      const valid = yield* validateInput(
        Schema.Struct({
          runId: Schema.NonEmptyString,
          sampleId: Schema.NonEmptyString,
          usage: StoredRunUsageSchema
        }),
        input,
        "checkpoint"
      )
      if (
        valid.usage.total !==
        valid.usage.prompt +
          valid.usage.completion +
          valid.usage.cache_read +
          valid.usage.cache_write
      ) {
        return yield* writeError(
          "checkpoint",
          "invalid",
          "Usage total must include all token categories"
        )
      }
      yield* writer
        .transactInteractive(recordModelRunUsage(sql, valid))
        .pipe(Effect.mapError(mapFailure("checkpoint", { runId: valid.runId })))
    }
  )

  const recordLocalInstructions: ChatWriteStore["Service"]["recordLocalInstructions"] = Effect.fn(
    function* (input) {
      const encoded = JSON.stringify(input.sources)
      yield* writer
        .transactInteractive(
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly existing: string | null
            }>`SELECT json_extract(metadata_json, '$.local_instructions') AS existing
        FROM chat_runs WHERE run_id = ${input.runId}`
            if (rows[0] === undefined)
              return yield* writeError("checkpoint", "not_found", "Run not found")
            if (rows[0].existing === encoded) return
            yield* sql`UPDATE chat_runs SET metadata_json = json_set(metadata_json,
        '$.local_instructions', json(${encoded})) WHERE run_id = ${input.runId}`
          })
        )
        .pipe(Effect.mapError(mapFailure("checkpoint", { runId: input.runId })))
    }
  )

  const recordMemoryContext: ChatWriteStore["Service"]["recordMemoryContext"] = (input) =>
    writer
      .transactInteractive(recordMemoryContextInTransaction(sql, input))
      .pipe(Effect.mapError(mapFailure("checkpoint", { runId: input.runId })))

  return ChatWriteStore.of({
    executionBudget: (runId) =>
      readExecutionBudget(sql, runId).pipe(Effect.mapError(mapFailure("start", { runId }))),
    sessionTreeRoot: (sessionId) => sessionTreeRoot(sql, sessionId, "start"),
    admitModelRequest: Effect.fn("SqliteChatWriteStore.admitModelRequest")(function* (
      runId: string,
      sampleId: string,
      plan?: PlanReading
    ) {
      const settings =
        plan === undefined
          ? undefined
          : yield* limits
              .settings()
              .pipe(
                Effect.mapError((cause) =>
                  writeError("start", "storage", "Could not read the plan limits", { runId, cause })
                )
              )
      const now = yield* DateTime.now
      return yield* writer
        .transactInteractive(
          Effect.gen(function* () {
            if (!sampleId.trim())
              return yield* writeError(
                "start",
                "invalid",
                "Model request identity must not be empty"
              )
            yield* assertRunModelAuthority(sql, runId)
            if (settings !== undefined) {
              const owner = yield* runQuotaClass(sql, runId)
              const decision = quotaDecision({
                reading: plan,
                limits: quotaLimits(settings),
                quotaClass: owner.quotaClass,
                itemLimitPercent: automationLimitPercent(settings, owner.automationId),
                now: DateTime.toEpochMillis(now)
              })
              if (decision.kind === QUOTA_DECISION.pause) {
                const until = iso(decision.until)
                yield* parkRunForQuota(sql, {
                  runId,
                  reason: decision.reason,
                  until,
                  timestamp: DateTime.formatIso(now)
                })
                return { kind: "paused", reason: decision.reason, until } as const
              }
            }
            yield* admitModelRequest(sql, runId, sampleId)
            return { kind: "admitted" } as const
          })
        )
        .pipe(Effect.mapError(mapFailure("start", { runId })))
    }),
    recordModelUsage,
    recordLocalInstructions,
    recordMemoryContext,
    ...makeChatAdmission({
      writer,
      chatEvents,
      sessionEvents,
      catalog,
      intelligence,
      limits,
      rules
    }),
    ...makeChatCheckpoint({ writer, chatEvents, sessionEvents }),
    ...makeChatTerminal({ writer, chatEvents, sessionEvents }),
    ...makeStopEndedWork({ writer, sessionEvents }),
    ...makeAgentSpawner({ writer, chatEvents, sessionEvents, intelligence, rules }),
    ...makeChatQueue({ writer }),
    ...makeChatRecovery({ writer, chatEvents, sessionEvents, intelligence })
  })
}

export { makeChatWriteStore }
