import { DateTime, Effect } from "effect"
import { PAUSE_REASON, type ToolResult } from "@arden-hq/loop"
import { isActiveRunStatus } from "@arden-hq/protocol/runs"

import type { PersistenceDeps } from "./deps.js"
import { CALL_PLAN, readCallPlan } from "./task-next-move.js"
import { EFFECT_TARGET_RESULT, storeEffectTarget } from "./effect-targets.js"
import { JsonObjectSchema } from "../json.js"
import {
  TASK_TOOL_CALL_PLAN,
  TaskDirectionReceiptSchema,
  type ToolCallPlan
} from "../work/task-direction.js"
import { TOOL_STATUS, unresolvedToolStatusList } from "./status-sets.js"
import {
  appendApprovalDraft,
  appendEscalatedApprovalDraft,
  approvalInput,
  decodePrompt,
  ensurePendingToolApprovalInTransaction,
  type PendingToolApprovalInput,
  resumeApprovedTool,
  setRunPending
} from "./tool-approvals.js"
import { approvalPermissionContext } from "./permissions.js"
import {
  approvedFollowUpOf,
  beginLineage,
  detachedLineage,
  lineageColumns,
  recordAgentCall
} from "./script-journal.js"
import { decodeJson, encodeJson, JsonColumnError } from "./json.js"
import { detachedOwnedCalls, requireLiveWorkflowOwner } from "./run-cause.js"
import { ensureMutationReceipt } from "../tools/mutation-receipt.js"
import { readRunAuthority, RUN_AUTHORITY_STATE } from "./run-context.js"
import { refreshChangeEvidence } from "./mutation-links.js"
import { settleToolExecutionInTransaction } from "./tool-receipts.js"
import { settleUncertainRow } from "./tool-terminal.js"
import { stripChangeEvidence } from "../tools/change-evidence.js"
import {
  type ChatRunRow,
  decodeIdentity,
  decodeResult,
  decodeStoredResult,
  loadRow,
  mapToolError,
  preserveToolError,
  publishLargeToolResult,
  requireRow,
  toolError,
  type UpdatedToolRow,
  validateRowIdentity,
  type ValidToolExecutionIdentity
} from "./tool-rows.js"
import {
  type EffectTarget,
  type EffectTargetOrigin,
  MAX_CALL_TARGETS
} from "../../execution/tool-effect.js"
import {
  TOOL_STORE_FAILURE,
  type ToolApprovalPrompt,
  type ToolExecutionIdentity,
  type ToolExecutionOutcome,
  ToolExecutionStore
} from "../tools/store.js"

const UNCERTAIN_DETAIL =
  "This state-changing tool may have completed before the interruption. Confirm whether it completed; Arden will not run it again automatically."

export const makeToolExecutions = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">): Pick<
  ToolExecutionStore["Service"],
  | "begin"
  | "admitPlanned"
  | "complete"
  | "pause"
  | "uncertain"
  | "requireOutcomeDecision"
  | "recover"
  | "runningCount"
  | "target"
> => {
  const sql = writer.sql

  const publishPendingApproval = Effect.fn("SqliteToolExecutionStore.publishPendingApproval")(
    function* (
      id: ValidToolExecutionIdentity,
      approval: PendingToolApprovalInput,
      timestamp: string,
      op: "pause" | "uncertain"
    ) {
      const draft = yield* ensurePendingToolApprovalInTransaction(
        sql,
        sessionEvents,
        approval,
        timestamp,
        op
      )
      yield* setRunPending(sql, id, timestamp, op)
      const committed = yield* appendApprovalDraft(sql, chatEvents, id.sessionId, id, op, draft)
      if (draft !== null) yield* appendEscalatedApprovalDraft(sql, chatEvents, id.sessionId, draft)
      if (committed !== null) {
        yield* sql`UPDATE sessions SET last_activity = ${timestamp} WHERE session_id = ${id.sessionId}`
        yield* sessionEvents.appendInTransaction("session_activity", id.sessionId)
      }
    }
  )

  const notAdmitted = Effect.fn("SqliteToolExecutionStore.notAdmitted")(function* (
    id: ToolExecutionIdentity
  ) {
    const run = yield* readRunAuthority(sql, id.runId)
    if (run === undefined)
      return yield* toolError("begin", "not_found", "Owning chat run was not found", id)
    if (run.budget_missing === 1)
      return yield* toolError("begin", "corrupt", "This Run's token budget is missing", id)
    return run.authority === RUN_AUTHORITY_STATE.active
      ? undefined
      : ({ _tag: "NotAdmitted", authority: run.authority } as const)
  })

  const uncertain = Effect.fn("SqliteToolExecutionStore.uncertain")(function* (
    input: ToolExecutionIdentity
  ) {
    const id = yield* decodeIdentity(input, "uncertain")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const current = yield* requireRow(sql, id, "uncertain")
          const outcome = yield* settleUncertainRow(sql, id, "uncertain", current)
          if (id.changesState && outcome.status === TOOL_STATUS.uncertain) {
            const [run] = yield* sql<ChatRunRow>`
              SELECT status FROM chat_runs WHERE run_id = ${id.runId} AND session_id = ${id.sessionId} LIMIT 1`
            if (run === undefined)
              return yield* toolError("uncertain", "not_found", "Owning chat run was not found", id)
            if (isActiveRunStatus(run.status)) {
              const ts = DateTime.formatIso(yield* DateTime.now)
              yield* publishPendingApproval(
                id,
                approvalInput(
                  id,
                  "tool_outcome",
                  "verify_outcome",
                  UNCERTAIN_DETAIL,
                  UNCERTAIN_DETAIL
                ),
                ts,
                "uncertain"
              )
            }
          }
          return outcome.result
        })
      )
      .pipe(Effect.mapError(preserveToolError("uncertain", id)))
  })

  return {
    uncertain,
    admitPlanned: Effect.fn("SqliteToolExecutionStore.admitPlanned")(function* (
      call: Pick<ToolExecutionIdentity, "runId" | "toolCallId">
    ) {
      const plan = yield* readCallPlan(sql, call).pipe(
        Effect.mapError((c) =>
          c instanceof JsonColumnError
            ? toolError("admit", "corrupt", "The call's stored plan is unreadable", call, c)
            : toolError("admit", "storage", "Could not read the call's plan", call, c)
        )
      )
      if (plan === CALL_PLAN.noCall)
        return yield* toolError("admit", "not_found", "The call was never started", call)
      return plan
    }),
    complete: Effect.fn("SqliteToolExecutionStore.complete")(function* (
      input: ToolExecutionIdentity,
      inputResult: ToolResult
    ) {
      const id = yield* decodeIdentity(input, "complete")
      const stripped = stripChangeEvidence(inputResult)
      const result = yield* decodeResult(
        id.changesState ? ensureMutationReceipt(id, stripped) : stripped,
        "complete",
        id
      )
      const published = yield* writer.withToolResults(publishLargeToolResult(id, result)).pipe(
        Effect.catch((c) =>
          Effect.logWarning("Could not save a large tool result outside the database", {
            tool: id.toolName,
            cause: c.cause
          }).pipe(Effect.as(undefined))
        )
      )
      const endedAt = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transactInteractive(
          settleToolExecutionInTransaction(sql, input, inputResult, endedAt, { published })
        )
        .pipe(Effect.mapError(preserveToolError("complete", input)))
    }),
    pause: Effect.fn("SqliteToolExecutionStore.pause")(function* (
      input: ToolExecutionIdentity,
      inputPrompt: ToolApprovalPrompt
    ) {
      const id = yield* decodeIdentity(input, "pause")
      const prompt = yield* decodePrompt(inputPrompt, id)
      const timestamp = DateTime.formatIso(yield* DateTime.now)
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* requireLiveWorkflowOwner(sql, id, "pause")
            const current = yield* requireRow(sql, id, "pause")
            if (current.status !== TOOL_STATUS.running && current.status !== TOOL_STATUS.paused)
              return yield* toolError(
                "pause",
                "conflict",
                "Settled tool execution cannot be paused",
                id
              )
            if (current.status === TOOL_STATUS.running) {
              const updated = yield* sql<UpdatedToolRow>`
                UPDATE tool_calls SET status = 'paused', ended_at = ${timestamp}
                WHERE run_id = ${id.runId} AND tool_call_id = ${id.toolCallId}
                  AND status = 'running' RETURNING status`
              if (updated.length !== 1)
                return yield* toolError(
                  "pause",
                  "conflict",
                  "Tool execution changed before pause",
                  id
                )
            }
            const perm =
              prompt.reason === PAUSE_REASON.approval
                ? yield* approvalPermissionContext(sql, {
                    runId: id.runId,
                    toolName: id.toolName,
                    source: id.source,
                    data: prompt.data
                  }).pipe(
                    Effect.mapError((c) =>
                      toolError(
                        "pause",
                        c.reason === TOOL_STORE_FAILURE.invalid
                          ? TOOL_STORE_FAILURE.invalid
                          : TOOL_STORE_FAILURE.storage,
                        c.message,
                        id,
                        c
                      )
                    )
                  )
                : null
            yield* publishPendingApproval(
              id,
              approvalInput(
                id,
                "tool_approval",
                prompt.reason,
                prompt.preview ?? prompt.detail ?? null,
                prompt.detail ?? prompt.preview ?? null,
                prompt,
                perm ?? undefined
              ),
              timestamp,
              "pause"
            )
          })
        )
        .pipe(Effect.mapError(preserveToolError("pause", id)))
    }),
    recover: Effect.fn("SqliteToolExecutionStore.recover")(function* (
      inputs: ReadonlyArray<ToolExecutionIdentity>
    ) {
      const identities = yield* Effect.forEach(inputs, (input) => decodeIdentity(input, "recover"))
      const callIds = new Set<string>()
      for (const id of identities) {
        if (callIds.has(id.toolCallId))
          return yield* toolError(
            "recover",
            "invalid",
            "Recovery contains duplicate tool-call ids",
            id
          )
        callIds.add(id.toolCallId)
      }
      if (identities.length === 0) return new Map()
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const recovered = new Map<string, ToolExecutionOutcome>()
            for (const id of identities) {
              const row = yield* loadRow(sql, id, "recover")
              if (row === null) continue
              const status = yield* validateRowIdentity(row, id, "recover")
              if (status !== TOOL_STATUS.paused && status !== TOOL_STATUS.ready)
                recovered.set(
                  id.toolCallId,
                  yield* settleUncertainRow(sql, id, "recover", { row, status })
                )
            }
            return recovered
          })
        )
        .pipe(Effect.mapError(preserveToolError("recover")))
    }),
    begin: Effect.fn("SqliteToolExecutionStore.begin")(function* (
      input: ToolExecutionIdentity,
      options: { readonly backgrounded?: ReadonlySet<string>; readonly plan?: ToolCallPlan } = {}
    ) {
      const id = yield* decodeIdentity(input, "begin")
      const argsJson = yield* encodeJson(JsonObjectSchema, id.arguments).pipe(
        Effect.mapError(mapToolError("begin", "invalid", "Tool arguments must be JSON-safe", id))
      )
      const shownJson =
        options.plan?.kind !== TASK_TOOL_CALL_PLAN.turn || options.plan.shown === undefined
          ? null
          : yield* encodeJson(TaskDirectionReceiptSchema, options.plan.shown).pipe(
              Effect.mapError(
                mapToolError("begin", "invalid", "The call's planned direction is invalid", id)
              )
            )
      const planned =
        options.plan?.kind === TASK_TOOL_CALL_PLAN.call
          ? sql`(SELECT planned_from_json FROM tool_calls
              WHERE run_id = ${id.runId} AND tool_call_id = ${options.plan.toolCallId})`
          : sql`${shownJson}`
      return yield* writer
        .transactInteractive(
          Effect.gen(function* () {
            const [run] = yield* sql<ChatRunRow>`
              SELECT status FROM chat_runs WHERE run_id = ${id.runId} AND session_id = ${id.sessionId} LIMIT 1`
            if (run === undefined)
              return yield* toolError("begin", "not_found", "Owning chat run was not found", id)
            const lineage = yield* beginLineage(sql, id, options.plan)
            if (!isActiveRunStatus(run.status)) {
              const detached = yield* detachedLineage(sql, id, lineage)
              const deferredId = approvedFollowUpOf(lineage)
              const approved =
                deferredId === undefined
                  ? []
                  : yield* sql<{ readonly present: number }>`
                      SELECT 1 AS present FROM pending_approvals
                      WHERE run_id = ${id.runId} AND session_id = ${id.sessionId}
                        AND tool_call_id = ${deferredId} AND tool_name = ${id.toolName}
                        AND delivery_mode = 'deferred' AND status = 'approved'
                      UNION ALL SELECT 1 AS present FROM mail_compositions
                      WHERE run_id = ${id.runId} AND session_id = ${id.sessionId}
                        AND tool_call_id = ${deferredId} AND dispatch_id = ${id.toolCallId}
                        AND dispatch_tool = ${id.toolName} AND state IN ('saving', 'sending') LIMIT 1`
              if (detached.size === 0 && approved.length === 0)
                return yield* toolError("begin", "conflict", "Owning chat run is not active", id)
            }
            const existing = yield* loadRow(sql, id, "begin")
            if (existing !== null) {
              const status = yield* validateRowIdentity(existing, id, "begin")
              if (status === TOOL_STATUS.ready) {
                const refused = yield* notAdmitted(id)
                if (refused !== undefined) return refused
                const approval = yield* resumeApprovedTool(sql, id)
                return { _tag: "Started", ...(approval === undefined ? {} : { approval }) } as const
              }
              if (status === TOOL_STATUS.completed || status === TOOL_STATUS.uncertain) {
                const stored = yield* decodeStoredResult(existing, id, "begin")
                const result = yield* refreshChangeEvidence(sql, id, stored)
                return { _tag: "Recovered", outcome: { status, result } } as const
              }
              return yield* toolError(
                "begin",
                "conflict",
                "Tool execution is already in progress",
                id
              )
            }
            const refused = yield* notAdmitted(id)
            if (refused !== undefined) return refused
            if (id.changesState) {
              const unresolved = yield* sql<{
                readonly tool_call_id: string
                readonly status: string
                readonly script_tool_call_id: string | null
              }>`SELECT tool_call_id, status, script_tool_call_id FROM tool_calls
                WHERE run_id = ${id.runId} AND changes_state = 1 AND status IN ${unresolvedToolStatusList}`
              const bg = options.backgrounded ?? new Set<string>()
              const active = unresolved.filter(
                (r) => r.status !== TOOL_STATUS.running || !bg.has(r.tool_call_id)
              )
              const cross = active.filter(
                (r) => (r.script_tool_call_id ?? undefined) !== lineage.script
              )
              const detachedOwners =
                cross.length === 0
                  ? new Set<string>()
                  : yield* detachedOwnedCalls(
                      sql,
                      id.runId,
                      new Map([
                        ...(lineage.script === undefined
                          ? []
                          : [[id.toolCallId, lineage.script] as const]),
                        ...cross.flatMap((r) =>
                          r.script_tool_call_id === null
                            ? []
                            : [[r.tool_call_id, r.script_tool_call_id] as const]
                        )
                      ])
                    )
              const callerDetached = detachedOwners.has(id.toolCallId)
              const blocking = active.some(
                (r) =>
                  (r.script_tool_call_id ?? undefined) === lineage.script ||
                  (!callerDetached && !detachedOwners.has(r.tool_call_id))
              )
              if (blocking)
                return yield* toolError(
                  "begin",
                  "blocked",
                  "A state-changing tool outcome is uncertain",
                  id
                )
            }
            const startedAt = DateTime.formatIso(yield* DateTime.now)
            const [parentCall, nesting, script] = lineageColumns(lineage)
            yield* sql`INSERT INTO tool_calls (
                run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, effect,
                status, result_json, started_at, ended_at, planned_from_json, parent_tool_call_id,
                nesting, script_tool_call_id
              ) VALUES (${id.runId}, ${id.sessionId}, ${id.toolCallId}, ${id.toolName}, ${argsJson},
                ${Number(id.changesState)}, ${id.effect ?? null}, 'running', NULL, ${startedAt}, NULL,
                ${planned}, ${parentCall}, ${nesting}, ${script})`
            yield* recordAgentCall(sql, id, lineage)
            return { _tag: "Started" } as const
          })
        )
        .pipe(Effect.mapError(preserveToolError("begin", id)))
    }),
    requireOutcomeDecision: Effect.fn("SqliteToolExecutionStore.requireOutcomeDecision")(
      function* (input: Pick<ToolExecutionIdentity, "runId" | "sessionId">) {
        const [blocker] = yield* sql<{
          readonly tool_call_id: string
          readonly tool_name: string
          readonly arguments_json: string
        }>`SELECT tool_call_id, tool_name, arguments_json FROM tool_calls
          WHERE run_id = ${input.runId} AND session_id = ${input.sessionId}
            AND changes_state = 1 AND status = 'uncertain'
          ORDER BY started_at, tool_call_id LIMIT 1`
        if (blocker === undefined) {
          const waiting = yield* sql<{ readonly tool_call_id: string }>`
            SELECT tool_call_id FROM tool_calls
            WHERE run_id = ${input.runId} AND session_id = ${input.sessionId}
              AND changes_state = 1 AND status = 'paused' LIMIT 1`
          return waiting.length > 0 ? "awaiting_approval" : "stalled"
        }
        const args = yield* decodeJson(JsonObjectSchema, blocker.arguments_json).pipe(
          Effect.mapError(
            mapToolError(
              "require_outcome_decision",
              "corrupt",
              "Uncertain tool arguments are invalid"
            )
          )
        )
        yield* uncertain({
          runId: input.runId,
          sessionId: input.sessionId,
          toolCallId: blocker.tool_call_id,
          toolName: blocker.tool_name,
          arguments: args,
          changesState: true
        })
        return "decision_required"
      },
      Effect.mapError(preserveToolError("require_outcome_decision"))
    ),
    runningCount: Effect.fn("SqliteToolExecutionStore.runningCount")(
      function* (runIds: ReadonlyArray<string>) {
        if (runIds.length === 0) return 0
        const [row] = yield* sql<{ readonly count: number }>`
          SELECT count(*) AS count FROM tool_calls WHERE status = 'running' AND run_id IN ${sql.in(runIds)}`
        return row?.count ?? 0
      },
      Effect.mapError(mapToolError("recover", "storage", "Could not count running tool executions"))
    ),
    target: Effect.fn("SqliteToolExecutionStore.target")(function* (input: {
      readonly runId: string
      readonly toolCallId: string
      readonly target: EffectTarget
      readonly origin: EffectTargetOrigin
    }) {
      const at = DateTime.formatIso(yield* DateTime.now)
      const stored = yield* writer
        .transactInteractive(storeEffectTarget(sql, input, at))
        .pipe(Effect.mapError(preserveToolError("target", input)))
      if (stored === EFFECT_TARGET_RESULT.notRunning)
        return yield* toolError("target", "conflict", "The call is no longer running", input)
      if (stored === EFFECT_TARGET_RESULT.tooMany)
        return yield* toolError(
          "target",
          "conflict",
          `A call names at most ${MAX_CALL_TARGETS} objects`,
          input
        )
    })
  }
}
