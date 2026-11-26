import { TOOL_APPROVAL_ALTERNATIVE } from "@arden-hq/protocol/chat"
import type { ToolApprovalPrompt, ToolResult } from "@arden-hq/loop"
import { DateTime, Effect, Option, Schema } from "effect"
import type { ApprovalPresentationDraft } from "../tools/approval-draft.js"
import { JsonObjectSchema } from "../json.js"
import {
  DeferredToolCalls,
  type DeferredDecision,
  type DeferredDecisionInput,
  type DeferredToolCall
} from "../tools/deferred.js"
import type { PersistenceDeps } from "./deps.js"
import { decodeJson, encodeJson } from "./json.js"
import { journalAskChange } from "./ask-changes.js"
import { appendEscalatedApprovalDraft, approvalInput } from "./tool-approvals.js"
import { approvalPayload, cardStanding, pendingDecisionDraft } from "./tool-approval-drafts.js"
import { APPROVAL_STATUS, TOOL_APPROVAL_KIND, decodeResult, toolError } from "./tool-rows.js"
import { PersistedToolResultSchema } from "./tool-result-storage.js"
import { assertRunTaskBinding } from "./run-context.js"
import { noApprovalForRun } from "./approval-policy.js"
import { loadPendingDecisionRoutes } from "./decision-route-journal.js"
import { COMMAND_TOOL } from "../permissions/command-policy.js"
import { approvalPermissionContext } from "./permissions.js"
import { keepCommandResult } from "./tool-approval-resolve.js"
import { approvedEdits, saveCardRule } from "./tool-approval-rules.js"
import { followUpRecordableStatusList } from "./status-sets.js"
import { CALL_PLAN, needsReview, readCallPlan } from "./task-direction.js"
import type { SqlError } from "effect/unstable/sql/SqlError"
import { ToolExecutionStoreError } from "../tools/store.js"
import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"

const DEFERRED_DECISION = {
  notDeferred: "not_deferred",
  settled: "settled",
  approved: "approved"
} as const

interface DeferredRow {
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly tool_name: string
  readonly arguments_json: string
  readonly changes_state: number
  readonly payload_json: string
  readonly resolution_json: string | null
  readonly status: string
}

const decodeObject = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))

const deferredCall = (row: DeferredRow): DeferredToolCall | undefined => {
  const args = Option.getOrUndefined(decodeObject(row.arguments_json))
  const payload = Option.getOrUndefined(decodeObject(row.payload_json))
  if (args === undefined || payload === undefined) return undefined
  const data = Option.getOrUndefined(
    Schema.decodeUnknownOption(JsonObjectSchema)(payload["approval_data"])
  )
  const savedIn = payload["saved_in"]
  const standing = cardStanding({ granted: savedIn !== undefined, data, savedIn })
  const resolution =
    row.resolution_json === null
      ? undefined
      : Option.getOrUndefined(decodeObject(row.resolution_json))
  if (row.resolution_json !== null && resolution === undefined) return undefined
  const rawEdited = resolution?.["edited_arguments"]
  const editedArguments =
    rawEdited === undefined
      ? undefined
      : Option.getOrUndefined(Schema.decodeUnknownOption(JsonObjectSchema)(rawEdited))
  if (rawEdited !== undefined && editedArguments === undefined) return undefined
  const rawAlternative = resolution?.["alternative"]
  if (rawAlternative !== undefined && rawAlternative !== TOOL_APPROVAL_ALTERNATIVE.draft)
    return undefined
  return {
    runId: row.run_id,
    sessionId: row.session_id,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    arguments: args,
    changesState: row.changes_state === 1,
    data: standing.data,
    ...(standing.grantStanding === undefined ? {} : { grantStanding: standing.grantStanding }),
    ...(editedArguments === undefined
      ? {}
      : { edited: { requested: args, arguments: editedArguments } }),
    ...(rawAlternative === TOOL_APPROVAL_ALTERNATIVE.draft
      ? { alternative: TOOL_APPROVAL_ALTERNATIVE.draft }
      : {})
  }
}

export const makeDeferredToolCalls = ({
  writer,
  sessionEvents,
  chatEvents
}: Pick<
  PersistenceDeps,
  "writer" | "sessionEvents" | "chatEvents"
>): DeferredToolCalls["Service"] => {
  const sql = writer.sql

  const defer = Effect.fn("DeferredToolCalls.defer")(function* (input: {
    readonly call: DeferredToolCall
    readonly prompt: ToolApprovalPrompt<ApprovalPresentationDraft>
  }) {
    const { call, prompt } = input
    const identity = { runId: call.runId, toolCallId: call.toolCallId }
    const permission =
      call.toolName === COMMAND_TOOL
        ? yield* approvalPermissionContext(sql, {
            runId: call.runId,
            toolName: call.toolName,
            source: undefined,
            data: prompt.data
          }).pipe(
            Effect.mapError((cause) =>
              toolError("pause", "storage", cause.message, identity, cause)
            )
          )
        : null
    const card = approvalInput(
      {
        runId: call.runId,
        sessionId: call.sessionId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        arguments: call.arguments,
        changesState: call.changesState
      },
      "tool_approval",
      "approval",
      prompt.preview ?? null,
      prompt.preview ?? null,
      prompt,
      permission ?? undefined
    )
    const payload = yield* encodeJson(JsonObjectSchema, approvalPayload(card)).pipe(
      Effect.mapError((cause) =>
        toolError("pause", "corrupt", "Deferred card payload is invalid", identity, cause)
      )
    )
    const args = yield* encodeJson(JsonObjectSchema, call.arguments).pipe(
      Effect.mapError((cause) =>
        toolError("pause", "corrupt", "Deferred call arguments are invalid", identity, cause)
      )
    )
    const at = DateTime.formatIso(yield* DateTime.now)
    const draft = yield* pendingDecisionDraft(card, "pause", at, "deferred")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          if (needsReview(yield* readCallPlan(sql, identity))) return CALL_PLAN.needsReview
          const inserted = yield* sql`INSERT INTO pending_approvals (run_id, session_id,
            tool_call_id, delivery_mode, tool_name, action, scope, preview, diff, kind,
            payload_json, arguments_json, changes_state, status, requested_at)
          VALUES (${call.runId}, ${call.sessionId}, ${call.toolCallId}, 'deferred',
            ${call.toolName}, ${card.action}, ${card.scope}, ${card.preview}, ${card.diff ?? null},
            'tool_approval', ${payload}, ${args}, ${call.changesState ? 1 : 0}, 'pending', ${at})
          ON CONFLICT (run_id, tool_call_id) DO NOTHING RETURNING tool_call_id`
          if (inserted.length === 0) return "published" as const
          const routes = yield* loadPendingDecisionRoutes(
            sql,
            "deferred",
            call.runId,
            call.toolCallId
          )
          yield* appendEscalatedApprovalDraft(sql, chatEvents, call.sessionId, draft, routes, true)
          yield* journalAskChange(sql, sessionEvents, {
            kind: "approval_opened",
            runId: call.runId,
            sessionId: call.sessionId,
            toolCallId: call.toolCallId,
            toolName: call.toolName
          })
          return "published" as const
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          toolError("pause", "storage", "Could not keep the deferred card", identity, cause)
        )
      )
  })

  const decideInTransaction = makeDeferredDecisionInTransaction({ sql, sessionEvents })
  const decide: DeferredToolCalls["Service"]["decide"] = (input) =>
    writer
      .transact(
        decideInTransaction(input).pipe(
          Effect.tap((decision) =>
            decision.kind === DEFERRED_DECISION.notDeferred
              ? Effect.void
              : keepCommandResult(sql, input)
          )
        )
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof ToolExecutionStoreError
            ? cause
            : toolError(
                "resolve",
                "storage",
                "Could not decide the deferred card",
                { runId: input.runId, toolCallId: input.toolCallId },
                cause
              )
        )
      )

  const approvedUnrun = Effect.fn("DeferredToolCalls.approvedUnrun")(function* () {
    const rows = yield* sql<DeferredRow>`SELECT run_id, session_id, tool_call_id, tool_name,
        arguments_json, changes_state, payload_json, resolution_json, status
      FROM pending_approvals WHERE delivery_mode = 'deferred' AND status = 'approved'
      ORDER BY resolved_at, run_id, tool_call_id`.pipe(
      Effect.mapError((cause) =>
        toolError("recover", "storage", "Could not list approved deferred calls", undefined, cause)
      )
    )
    return rows.flatMap((row) => deferredCall(row) ?? [])
  })

  const rejectSidePending = Effect.fn("DeferredToolCalls.rejectSidePending")(function* () {
    const rows = yield* sql<{ readonly run_id: string; readonly tool_call_id: string }>`
      SELECT run_id, tool_call_id FROM pending_approvals
      WHERE delivery_mode = 'deferred' AND status = 'pending'
      ORDER BY requested_at, run_id, tool_call_id`.pipe(
      Effect.mapError((cause) =>
        toolError("recover", "storage", "Could not list older Side chat cards", undefined, cause)
      )
    )
    for (const row of rows) {
      const noApproval = yield* noApprovalForRun(sql, row.run_id).pipe(
        Effect.mapError((cause) =>
          toolError(
            "recover",
            "storage",
            "Could not inspect older Side chat card",
            undefined,
            cause
          )
        )
      )
      if (!noApproval) continue
      yield* decide({
        runId: row.run_id,
        toolCallId: row.tool_call_id,
        approved: false,
        result: ""
      })
    }
  })

  const recordRun = Effect.fn("DeferredToolCalls.recordRun")(function* (input: {
    readonly runId: string
    readonly toolCallId: string
    readonly result: ToolResult
  }) {
    const identity = { runId: input.runId, toolCallId: input.toolCallId }
    const persisted = yield* decodeResult(input.result, "complete", identity)
    const result = yield* encodeJson(PersistedToolResultSchema, persisted).pipe(
      Effect.mapError((cause) =>
        toolError("complete", "corrupt", "The follow-up result is invalid", identity, cause)
      )
    )
    yield* writer
      .transact(
        sql`UPDATE pending_approvals SET status = 'ran', result_json = ${result}
        WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId}
          AND delivery_mode = 'deferred'
          AND status IN ${followUpRecordableStatusList}
          AND result_json IS NULL`
      )
      .pipe(
        Effect.mapError((cause) =>
          toolError("complete", "storage", "Could not record the follow-up", identity, cause)
        )
      )
  })

  return DeferredToolCalls.of({ defer, decide, approvedUnrun, rejectSidePending, recordRun })
}

const keepCardRule = Effect.fn("DeferredToolCalls.keepCardRule")(function* (
  sql: PersistenceDeps["writer"]["sql"],
  row: DeferredRow,
  grantList: DeferredDecisionInput["grantList"]
) {
  const identity = { runId: row.run_id, toolCallId: row.tool_call_id }
  const payload = Option.getOrUndefined(decodeObject(row.payload_json))
  if (payload === undefined)
    return yield* toolError("resolve", "corrupt", "The deferred card is unreadable", identity)
  const saved = yield* saveCardRule(sql, {
    approval: row,
    payload,
    decision: { ...identity, grantList }
  })
  if (saved === null) return row
  const stored = yield* encodeJson(JsonObjectSchema, { ...payload, saved_in: saved }).pipe(
    Effect.mapError((cause) =>
      toolError("resolve", "corrupt", "Deferred card payload is invalid", identity, cause)
    )
  )
  yield* sql`UPDATE pending_approvals SET payload_json = ${stored}
    WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
      AND delivery_mode = 'deferred'`
  return { ...row, payload_json: stored }
})

export const makeDeferredDecisionInTransaction = ({
  sql,
  sessionEvents
}: {
  readonly sql: PersistenceDeps["writer"]["sql"]
  readonly sessionEvents: PersistenceDeps["sessionEvents"]
}): ((
  input: DeferredDecisionInput
) => Effect.Effect<
  | { kind: typeof DEFERRED_DECISION.notDeferred; call?: never }
  | { kind: typeof DEFERRED_DECISION.settled; call?: never }
  | { kind: typeof DEFERRED_DECISION.approved; call: DeferredToolCall },
  SqlError | ToolExecutionStoreError | SessionLifecycleEventError,
  UnitOfWork
>) =>
  Effect.fn("DeferredToolCalls.decideInTransaction")(function* (input: DeferredDecisionInput) {
    const identity = { runId: input.runId, toolCallId: input.toolCallId }
    const at = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<DeferredRow & { readonly requested_at: string }>`SELECT run_id,
  session_id, tool_call_id, tool_name, arguments_json, changes_state, payload_json,
  resolution_json, status, requested_at
FROM pending_approvals
WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId}
  AND delivery_mode = 'deferred'`
    const row = rows[0]
    if (row === undefined) return { kind: DEFERRED_DECISION.notDeferred } satisfies DeferredDecision
    if (input.askedAt !== undefined && input.askedAt !== row.requested_at)
      return yield* toolError(
        "resolve",
        "conflict",
        "This card was asked again; answer it as it is now",
        identity
      )
    if (input.approved === undefined)
      return yield* toolError(
        "resolve",
        "conflict",
        "Choose approve or reject for this deferred card; it is still pending",
        identity
      )
    if (input.edits !== undefined && input.approved !== true)
      return yield* toolError("resolve", "invalid", "Edits on the card require approval", identity)
    if (
      input.alternative !== undefined &&
      (input.approved !== true ||
        input.grantStanding === true ||
        input.attachFolderToSpace === true)
    )
      return yield* toolError(
        "resolve",
        "invalid",
        "Save as draft is its own answer: it approves the draft and grants nothing",
        identity
      )
    if (
      (input.grantStanding === true &&
        (input.approved !== true || row.tool_name !== COMMAND_TOOL)) ||
      input.attachFolderToSpace === true
    )
      return yield* toolError(
        "resolve",
        "conflict",
        "This deferred card cannot grant standing or folder access; it is still pending",
        identity
      )
    if (input.result.trim().length > 0)
      return yield* toolError(
        "resolve",
        "conflict",
        "This deferred card cannot deliver feedback to its completed run; it is still pending",
        identity
      )
    if (row.status !== APPROVAL_STATUS.pending) {
      const previous =
        row.resolution_json === null
          ? null
          : yield* decodeJson(JsonObjectSchema, row.resolution_json).pipe(
              Effect.mapError((cause) =>
                toolError(
                  "resolve",
                  "corrupt",
                  "Stored tool approval resolution is corrupt",
                  identity,
                  cause
                )
              )
            )
      const same =
        previous === null
          ? (row.status === APPROVAL_STATUS.rejected) === !input.approved &&
            input.edits === undefined &&
            input.alternative === undefined
          : previous.approved === input.approved &&
            (previous.grant_standing === true) === (input.grantStanding === true) &&
            (previous.grant_list ?? undefined) === input.grantList &&
            (previous.edited_arguments !== undefined) === (input.edits !== undefined) &&
            (previous.alternative ?? null) === (input.alternative?.kind ?? null)
      if (!same)
        return yield* toolError(
          "resolve",
          "conflict",
          "This card was already decided the other way",
          identity
        )
      return { kind: DEFERRED_DECISION.settled } satisfies DeferredDecision
    }
    if (input.alternative !== undefined && !input.alternative.offeredBy(row.tool_name))
      return yield* toolError(
        "resolve",
        "invalid",
        "This call cannot be saved as a draft",
        identity
      )
    const editedArguments = yield* approvedEdits(
      { arguments_json: row.arguments_json },
      { kind: TOOL_APPROVAL_KIND.approval, tool_name: row.tool_name },
      { runId: row.run_id, toolCallId: row.tool_call_id, edits: input.edits ?? null }
    )
    if (input.approved && (yield* noApprovalForRun(sql, row.run_id))) {
      return yield* toolError(
        "resolve",
        "conflict",
        "Side chats cannot approve pending tool calls; reject this card or close the Side chat",
        identity
      )
    }
    if (input.approved)
      yield* assertRunTaskBinding(sql, row.run_id).pipe(
        Effect.mapError((cause) =>
          toolError(
            "resolve",
            "conflict",
            "This card's Run no longer has authority to execute the call",
            identity,
            cause
          )
        )
      )
    const resolutionJson = yield* encodeJson(JsonObjectSchema, {
      approved: input.approved,
      feedback: null,
      ...(input.grantStanding === true ? { grant_standing: true } : {}),
      ...(input.grantList === undefined ? {} : { grant_list: input.grantList }),
      ...(editedArguments === null ? {} : { edited_arguments: editedArguments }),
      ...(input.alternative === undefined ? {} : { alternative: input.alternative.kind })
    }).pipe(
      Effect.mapError((cause) =>
        toolError("resolve", "corrupt", "Tool approval resolution is invalid", identity, cause)
      )
    )
    yield* sql`UPDATE pending_approvals
  SET status = ${input.approved ? "approved" : "rejected"}, resolved_at = ${at},
      resolution_json = ${resolutionJson}
  WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
    AND delivery_mode = 'deferred' AND status = 'pending'`
    yield* sql`UPDATE sessions SET last_activity = ${at}
  WHERE session_id = ${row.session_id}`
    yield* sessionEvents.appendInTransaction("session_activity", row.session_id)
    if (!input.approved) return { kind: DEFERRED_DECISION.settled } satisfies DeferredDecision
    const nextRow = { ...row, resolution_json: resolutionJson }
    const call = deferredCall(
      input.grantStanding === true ? yield* keepCardRule(sql, nextRow, input.grantList) : nextRow
    )
    if (call === undefined)
      return yield* toolError("resolve", "corrupt", "The deferred call is unreadable", identity)
    return { kind: DEFERRED_DECISION.approved, call } satisfies DeferredDecision
  })
