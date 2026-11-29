import { DateTime, Effect, Option, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqlClient } from "effect/unstable/sql"
import { sha256Hex } from "@arden-hq/std/hash"

import type { SessionLifecycleEvents } from "../sessions/events.js"
import { ChatWriteError } from "../chat/store.js"
import { TOOL_STATUS } from "./status-sets.js"
import {
  canonicalToolArguments,
  decodeStoredResult,
  type LoadedToolRow,
  mapToolError,
  type PersistedToolResult,
  preserveToolError,
  resultEquivalent,
  storedResultJson,
  toolError,
  type ToolOperation,
  type UpdatedToolRow,
  type ValidToolExecutionIdentity,
  withoutChangeEvidence
} from "./tool-rows.js"
import { detachedWorkflowCalls } from "./run-cause.js"
import {
  loadSettledRunToolExecutionsInTransaction,
  type SettledRunToolExecution,
  settleUnstartedToolWorkForTerminalInTransaction
} from "./tool-receipts.js"
import { makeMutationReceipt } from "../tools/mutation-receipt.js"
import { messageTurnIdSql } from "./turns.js"
import { refreshChangeEvidence } from "./mutation-links.js"
import { type JsonObject, JsonObjectSchema } from "../json.js"
import {
  type StoredMessageEnvelope,
  StoredMessageEnvelopeSchema,
  withoutTurnStamp
} from "../transcript/model.js"
import { type ToolExecutionIdentity, UNCERTAIN_TOOL_RESULT } from "../tools/store.js"
import { writeError } from "./session-rows.js"

export const settleUncertainRow = Effect.fn("SqliteToolExecutionStore.settleUncertainRow")(
  function* (
    sql: SqlClient.SqlClient,
    id: ValidToolExecutionIdentity,
    op: "uncertain" | "recover",
    current: LoadedToolRow
  ) {
    const refresh = (r: PersistedToolResult) =>
      refreshChangeEvidence(sql, id, r).pipe(
        Effect.mapError(mapToolError(op, "storage", "Could not refresh mutation evidence", id))
      )
    const result = uncertainToolResult(id)
    if (current.status === TOOL_STATUS.completed)
      return {
        status: "completed" as const,
        result: yield* refresh(yield* decodeStoredResult(current.row, id, op))
      }
    if (current.status === TOOL_STATUS.uncertain) {
      const stored = yield* decodeStoredResult(current.row, id, op)
      if (!resultEquivalent(withoutChangeEvidence(stored), withoutChangeEvidence(result)))
        return yield* toolError(op, "corrupt", "Stored uncertain result is invalid", id)
      return { status: "uncertain" as const, result: yield* refresh(stored) }
    }
    if (current.status === TOOL_STATUS.paused)
      return yield* toolError(
        op,
        "blocked",
        "Paused tool execution requires an approval decision",
        id
      )
    if (current.status === TOOL_STATUS.ready)
      return yield* toolError(op, "blocked", "Approved tool execution is waiting to resume", id)
    const resultJson = yield* uncertainResultJson(op, id)
    const endedAt = DateTime.formatIso(yield* DateTime.now)
    const updated = yield* sql<UpdatedToolRow>`
      UPDATE tool_calls SET status = 'uncertain', result_json = ${resultJson}, ended_at = ${endedAt}
      WHERE run_id = ${id.runId} AND tool_call_id = ${id.toolCallId} AND status = 'running' RETURNING status`.pipe(
      Effect.mapError(mapToolError(op, "storage", "Could not record uncertain tool execution", id))
    )
    if (updated.length !== 1)
      return yield* toolError(
        op,
        "conflict",
        "Tool execution changed before uncertainty was recorded",
        id
      )
    return { status: "uncertain" as const, result: yield* refresh(result) }
  }
)

type UncertainToolIdentity = Pick<ToolExecutionIdentity, "runId" | "toolCallId" | "changesState">

const uncertainToolResult = (identity?: UncertainToolIdentity) =>
  identity?.changesState === true
    ? {
        ...UNCERTAIN_TOOL_RESULT,
        host: {
          mutation_receipt: makeMutationReceipt({
            identity,
            outcome: "unconfirmed",
            resource: { kind: "none" }
          })
        }
      }
    : UNCERTAIN_TOOL_RESULT

const uncertainResultJson = (op: ToolOperation, identity?: UncertainToolIdentity) =>
  storedResultJson(uncertainToolResult(identity), undefined).pipe(
    Effect.mapError(mapToolError(op, "corrupt", "Uncertain tool result is invalid"))
  )

export type RunEnding = "run_ended" | "process_restarted"

export const markRunToolExecutionsUncertainInTransaction = Effect.fn(
  "SqliteToolExecutionStore.markRunToolExecutionsUncertainInTransaction"
)(
  function* (sql: SqlClient.SqlClient, runId: string, endedAt: string, ending: RunEnding) {
    const running = yield* sql<{ readonly tool_call_id: string; readonly changes_state: number }>`
      SELECT tool_call_id, changes_state FROM tool_calls WHERE run_id = ${runId} AND status = 'running'`
    const scripts =
      ending === "process_restarted"
        ? new Set<string>()
        : yield* detachedWorkflowCalls(
            sql,
            runId,
            running.map((r) => r.tool_call_id)
          )
    const settled = running.filter((r) => !scripts.has(r.tool_call_id))
    if (settled.length === 0) return
    const resultJson = yield* uncertainResultJson("uncertain")
    yield* sql`UPDATE tool_calls SET status = 'uncertain', result_json = ${resultJson}, ended_at = ${endedAt}
      WHERE run_id = ${runId} AND status = 'running'
        AND tool_call_id IN ${sql.in(settled.map((r) => r.tool_call_id))}`
    for (const row of settled) {
      if (row.changes_state !== 1) continue
      const identity = { runId, toolCallId: row.tool_call_id, changesState: true }
      const mutationJson = yield* uncertainResultJson("uncertain", identity)
      const updated = yield* sql<UpdatedToolRow>`UPDATE tool_calls SET result_json = ${mutationJson}
        WHERE run_id = ${runId} AND tool_call_id = ${row.tool_call_id}
          AND changes_state = 1 AND status = 'uncertain' RETURNING status`
      if (updated.length !== 1)
        return yield* toolError(
          "uncertain",
          "conflict",
          "Mutation execution changed before its uncertainty receipt was recorded",
          identity
        )
    }
  },
  Effect.mapError(preserveToolError("uncertain"))
)

const RuntimeToolCallsSchema = Schema.Array(
  Schema.Struct({
    id: Schema.NonEmptyString,
    type: Schema.Literal("function"),
    function: Schema.Struct({ name: Schema.NonEmptyString, arguments: Schema.String }),
    changes_state: Schema.optionalKey(Schema.Boolean)
  })
)
const decodeOptionalId = Schema.decodeUnknownOption(Schema.NonEmptyString)
const decodeToolArguments = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))
const decodeBackgroundLaunch = Schema.decodeUnknownOption(
  Schema.Struct({ call_id: Schema.NonEmptyString })
)
const argumentsEquivalent = Schema.toEquivalence(JsonObjectSchema)
const messageEquivalent = Schema.toEquivalence(StoredMessageEnvelopeSchema)

interface ToolCallPositionBase {
  readonly toolCallId: string
  readonly toolName: string
  readonly changesState: boolean | undefined
  readonly messageIndex: number
}

type ToolCallPosition =
  | (ToolCallPositionBase & { readonly _tag: "ValidArguments"; readonly arguments: JsonObject })
  | (ToolCallPositionBase & { readonly _tag: "InvalidArguments" })

interface RecoverToolTranscriptInput {
  readonly operation: "finish" | "fail" | "cancel"
  readonly sessionId: string
  readonly runId: string
  readonly terminalAt: string
  readonly activeMessages: ReadonlyArray<StoredMessageEnvelope>
  readonly executions: ReadonlyArray<SettledRunToolExecution>
}

const corruptError = (input: RecoverToolTranscriptInput, message: string, cause?: unknown) =>
  new ChatWriteError({
    operation: input.operation,
    reason: "corrupt",
    message,
    sessionId: input.sessionId,
    runId: input.runId,
    ...(cause === undefined ? {} : { cause })
  })

const recoveryMessageId = (runId: string, toolCallId: string): string =>
  `tool-recovered-${sha256Hex(`${runId}\0${toolCallId}\0tool`)}`

const decodeEnvelope = (input: RecoverToolTranscriptInput, candidate: unknown) =>
  Schema.decodeUnknownEffect(StoredMessageEnvelopeSchema)(candidate).pipe(
    Effect.mapError((c) => corruptError(input, "Recovered tool output cannot be stored", c))
  )

const mediaOf = (exec: SettledRunToolExecution) =>
  (exec.result.model_content?.length ?? 0) > 0 ? { model_content: exec.result.model_content } : {}

const loadToolCallPositions = Effect.fn("ToolTranscript.loadToolCallPositions")(function* (
  input: RecoverToolTranscriptInput
) {
  const positions: ToolCallPosition[] = []
  const latestIds = new Set<string>()
  for (const [messageIndex, message] of [...input.activeMessages.entries()].reverse()) {
    if (message.role !== ROLE.assistant || message.tool_calls == null) continue
    const calls = yield* Schema.decodeUnknownEffect(RuntimeToolCallsSchema)(
      message.tool_calls
    ).pipe(
      Effect.mapError((c) => corruptError(input, "Stored assistant tool calls are corrupt", c))
    )
    const seen = new Set<string>()
    for (const call of calls) {
      if (seen.has(call.id))
        return yield* corruptError(input, `Stored assistant tool call id is duplicated: ${call.id}`)
      seen.add(call.id)
      if (latestIds.has(call.id)) continue
      latestIds.add(call.id)
      const base = {
        toolCallId: call.id,
        toolName: call.function.name,
        changesState: call.changes_state,
        messageIndex
      }
      const parsed = decodeToolArguments(call.function.arguments)
      positions.push(
        Option.isSome(parsed)
          ? {
              ...base,
              _tag: "ValidArguments",
              arguments: canonicalToolArguments(call.function.name, parsed.value)
            }
          : { ...base, _tag: "InvalidArguments" }
      )
    }
  }
  return positions.sort((a, b) => a.messageIndex - b.messageIndex)
})

const recoverBackgroundToolMessages = Effect.fn("ToolTranscript.recoverBackgroundToolMessages")(
  function* (input: RecoverToolTranscriptInput) {
    const ids = new Set<string>()
    const messages: StoredMessageEnvelope[] = []
    for (const message of input.activeMessages) {
      const launch = Option.getOrUndefined(decodeBackgroundLaunch(message.async_tool_launch))
      if (launch === undefined) continue
      if (ids.has(launch.call_id))
        return yield* corruptError(input, "Duplicate background tool launch")
      ids.add(launch.call_id)
      if (
        input.activeMessages.some(
          (m) =>
            m.role === ROLE.tool &&
            m.tool_call_id === launch.call_id &&
            m.async_tool_launch === undefined
        )
      )
        continue
      const exec = input.executions.find((item) => item.toolCallId === launch.call_id)
      const calls = yield* Effect.forEach(
        input.activeMessages.filter(
          (m) => m.role === ROLE.assistant && Array.isArray(m.tool_calls)
        ),
        (m) =>
          Schema.decodeUnknownEffect(RuntimeToolCallsSchema)(m.tool_calls).pipe(
            Effect.mapError((c) => corruptError(input, "Stored background call is invalid", c))
          )
      )
      const call = calls.flat().find((item) => item.id === launch.call_id)
      if (call === undefined)
        return yield* corruptError(input, "Background launch has no matching call")
      const args = Option.getOrUndefined(decodeToolArguments(call.function.arguments))
      if (
        exec !== undefined &&
        (exec.toolName !== call.function.name ||
          args === undefined ||
          !argumentsEquivalent(exec.arguments, canonicalToolArguments(call.function.name, args)))
      )
        return yield* corruptError(
          input,
          "Background tool identity disagrees with its durable execution"
        )
      messages.push(
        yield* decodeEnvelope(input, {
          ...(exec?.result.message_extras ?? {}),
          message_id: recoveryMessageId(input.runId, launch.call_id),
          role: ROLE.tool,
          tool_call_id: launch.call_id,
          content:
            exec?.result.content ??
            "Background execution was interrupted. Its outcome is unavailable; check the target state before retrying.",
          ...(exec === undefined ? {} : mediaOf(exec)),
          created_at: exec?.endedAt ?? input.terminalAt
        })
      )
    }
    return { messages, ids }
  }
)

const recoverTerminalToolMessages = Effect.fn("ToolTranscript.recoverTerminalToolMessages")(
  function* (stored: RecoverToolTranscriptInput) {
    const input: RecoverToolTranscriptInput = {
      ...stored,
      activeMessages: stored.activeMessages.filter((m) => m.forked_from === undefined)
    }
    const executions = new Map(input.executions.map((item) => [item.toolCallId, item]))
    if (executions.size !== input.executions.length)
      return yield* corruptError(input, "Settled tool execution ids are not unique")
    const background = yield* recoverBackgroundToolMessages(input)
    const positions = (yield* loadToolCallPositions(input)).filter(
      (p) => !background.ids.has(p.toolCallId)
    )
    const recovered: StoredMessageEnvelope[] = [...background.messages]
    for (const pos of positions) {
      const existing = input.activeMessages
        .slice(pos.messageIndex + 1)
        .filter(
          (m) =>
            m.role === ROLE.tool &&
            Option.getOrUndefined(decodeOptionalId(m.tool_call_id)) === pos.toolCallId
        )
      const exec = executions.get(pos.toolCallId)
      const matching =
        exec !== undefined &&
        pos._tag === "ValidArguments" &&
        exec.toolName === pos.toolName &&
        argumentsEquivalent(exec.arguments, pos.arguments) &&
        (pos.changesState === undefined || exec.changesState === pos.changesState)
          ? exec
          : undefined
      const expected =
        matching === undefined
          ? undefined
          : yield* decodeEnvelope(input, {
              ...(matching.result.message_extras ?? {}),
              message_id: recoveryMessageId(input.runId, matching.toolCallId),
              role: ROLE.tool,
              created_at: matching.endedAt,
              tool_call_id: matching.toolCallId,
              content: matching.result.content,
              ...mediaOf(matching)
            })
      if (existing.length > 1)
        return yield* corruptError(input, `Stored tool output is duplicated: ${pos.toolCallId}`)
      const actual = existing[0]
      if (actual !== undefined) {
        if (expected !== undefined) {
          const comparable = {
            ...expected,
            message_id: actual.message_id,
            created_at: actual.created_at
          }
          if (
            !messageEquivalent(withoutTurnStamp(actual), withoutTurnStamp(comparable)) &&
            !(exec?.confirmedOutcome === true && actual.content === UNCERTAIN_TOOL_RESULT.content)
          )
            return yield* corruptError(
              input,
              `Stored tool output disagrees with its durable result: ${pos.toolCallId}`
            )
        }
        continue
      }
      if (exec !== undefined && matching === undefined)
        return yield* corruptError(
          input,
          `Stored tool call identity disagrees with its durable execution: ${pos.toolCallId}`
        )
      recovered.push(
        expected ??
          (yield* decodeEnvelope(input, {
            message_id: recoveryMessageId(input.runId, pos.toolCallId),
            role: ROLE.tool,
            created_at: input.terminalAt,
            tool_call_id: pos.toolCallId,
            content:
              input.operation === "cancel"
                ? "The tool was not executed because the assistant run was cancelled before it started."
                : "The tool was not executed because the assistant run ended before it started."
          }))
      )
    }
    return recovered
  }
)

export const reconcileStoppedToolResultsInTransaction = Effect.fn(
  "ToolTranscript.reconcileStoppedToolResults"
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly operation: "fail" | "cancel"
    readonly sessionId: string
    readonly runId: string
    readonly terminalAt: string
    readonly activeMessages: ReadonlyArray<StoredMessageEnvelope>
    readonly kept: ReadonlyArray<StoredMessageEnvelope>
  }
) {
  yield* markRunToolExecutionsUncertainInTransaction(
    sql,
    input.runId,
    input.terminalAt,
    "run_ended"
  )
  const executions = new Map(
    (yield* loadSettledRunToolExecutionsInTransaction(sql, input.runId)).map((item) => [
      item.toolCallId,
      item
    ])
  )
  const answered = new Set(
    input.activeMessages.flatMap((message) =>
      message.role === ROLE.tool && typeof message.tool_call_id === "string"
        ? [message.tool_call_id]
        : []
    )
  )
  const recover: RecoverToolTranscriptInput = { ...input, executions: [...executions.values()] }
  return yield* Effect.forEach(input.kept, (message) => {
    if (
      message.role !== ROLE.tool ||
      typeof message.tool_call_id !== "string" ||
      message.async_tool_launch !== undefined
    )
      return Effect.succeed([message])
    if (answered.has(message.tool_call_id)) return Effect.succeed([])
    const exec = executions.get(message.tool_call_id)
    if (exec === undefined) return Effect.succeed([message])
    return decodeEnvelope(recover, {
      ...(exec.result.message_extras ?? {}),
      message_id: message.message_id,
      role: ROLE.tool,
      created_at: exec.endedAt,
      tool_call_id: exec.toolCallId,
      content: exec.result.content,
      ...mediaOf(exec)
    }).pipe(Effect.map((durable) => [durable]))
  }).pipe(Effect.map((messages) => messages.flat()))
})

const TERMINAL_BY_OP: Record<"finish" | "fail" | "cancel", "completed" | "failed" | "cancelled"> = {
  finish: "completed",
  fail: "failed",
  cancel: "cancelled"
}

export const settleTerminalToolsInTransaction = Effect.fn("Chat.settleTerminalTools")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly operation: "finish" | "fail" | "cancel"
    readonly sessionId: string
    readonly runId: string
    readonly turnId: string
    readonly terminalAt: string
    readonly ending: RunEnding
    readonly activeMessages: ReadonlyArray<StoredMessageEnvelope>
    readonly appendedMessages: ReadonlyArray<StoredMessageEnvelope>
    readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendEventInTransaction">
  }
) {
  yield* markRunToolExecutionsUncertainInTransaction(
    sql,
    input.runId,
    input.terminalAt,
    input.ending
  )
  yield* settleUnstartedToolWorkForTerminalInTransaction(
    sql,
    input.runId,
    input.terminalAt,
    TERMINAL_BY_OP[input.operation]
  )
  const owned = yield* sql<{ readonly message_id: string }>`
    SELECT message_id FROM session_messages
    WHERE session_id = ${input.sessionId}
      AND seq >= COALESCE((SELECT message_start_seq FROM session_turns
        WHERE session_id = ${input.sessionId} AND turn_id = ${input.turnId}), 0)
      AND ${messageTurnIdSql(sql, "session_messages")} = ${input.turnId}`.pipe(
    Effect.mapError((cause) =>
      writeError(input.operation, "storage", "Could not load terminal tool message ownership", {
        sessionId: input.sessionId,
        runId: input.runId,
        cause
      })
    )
  )
  const ids = new Set(owned.map((r) => r.message_id))
  const executions = yield* loadSettledRunToolExecutionsInTransaction(sql, input.runId)
  return yield* recoverTerminalToolMessages({
    ...input,
    activeMessages: [
      ...input.activeMessages.filter((m) => ids.has(m.message_id)),
      ...input.appendedMessages
    ],
    executions
  })
})
