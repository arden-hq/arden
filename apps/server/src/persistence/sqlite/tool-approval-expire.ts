import { DateTime, Effect, Option, Schema } from "effect"

import { isConnectionRequiredData } from "../../connections/recovery.js"
import { JsonObjectSchema } from "../json.js"
import { COMMAND_TOOL } from "../permissions/command-policy.js"
import {
  deferredOnTimeoutToolResult,
  timedOutLiveStateToolResult,
  type ExpireToolApprovalsResult,
  type ToolExecutionStore
} from "../tools/store.js"
import type { PersistenceDeps } from "./deps.js"
import { announceRunAskChange, journalAskChange } from "./run-question-read.js"
import { TOOL_STATUS } from "./status-sets.js"
import {
  decodeResult,
  preserveToolError,
  storedResultJson,
  toolError,
  type UpdatedToolRow
} from "./tool-rows.js"

const EXPIRE_BATCH = 50
const optJsonObj = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))
const optObj = Schema.decodeUnknownOption(JsonObjectSchema)

const deferredPayloadJson = (toolName: string, rawPayload: string): string => {
  const payload = Option.getOrUndefined(optJsonObj(rawPayload))
  if (payload === undefined) return rawPayload
  const {
    can_attach_folder_to_space: _attach,
    rule_places: rulePlaces,
    grant_principal: grantPrincipal,
    tool_source: toolSource,
    mcp_updated_at: mcpUpdatedAt,
    approval_data: rawApprovalData,
    ...rest
  } = payload
  const approvalData = Option.getOrUndefined(optObj(rawApprovalData))
  const cleanedData =
    approvalData === undefined
      ? rawApprovalData
      : (() => {
          const { refuse_unattended: _refuse, tool_grant: toolGrant, ...dataRest } = approvalData
          return toolName === COMMAND_TOOL && toolGrant !== undefined
            ? { ...dataRest, tool_grant: toolGrant }
            : dataRest
        })()
  return JSON.stringify({
    ...rest,
    ...(cleanedData === undefined ? {} : { approval_data: cleanedData }),
    ...(toolName === COMMAND_TOOL
      ? {
          ...(rulePlaces === undefined ? {} : { rule_places: rulePlaces }),
          ...(grantPrincipal === undefined ? {} : { grant_principal: grantPrincipal }),
          ...(toolSource === undefined ? {} : { tool_source: toolSource }),
          ...(mcpUpdatedAt === undefined ? {} : { mcp_updated_at: mcpUpdatedAt })
        }
      : {})
  })
}

interface DuePauseApprovalRow {
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly tool_name: string
  readonly action: string
  readonly scope: string
  readonly preview: string | null
  readonly diff: string | null
  readonly requested_at: string
  readonly payload_json: string
  readonly arguments_json: string
  readonly changes_state: number
  readonly tool_status: string
  readonly run_status: string
}

export const makeToolApprovalExpire = ({
  writer,
  sessionEvents
}: Pick<
  PersistenceDeps,
  "writer" | "sessionEvents"
>): ToolExecutionStore["Service"]["expireApprovals"] => {
  const sql = writer.sql
  return Effect.fn("SqliteToolExecutionStore.expireApprovals")(function* () {
    const now = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const due = yield* sql<DuePauseApprovalRow>`
            SELECT approval.run_id, approval.session_id, approval.tool_call_id, approval.tool_name,
                   approval.action, approval.scope, approval.preview, approval.diff,
                   approval.requested_at, approval.payload_json,
                   tool.arguments_json, tool.changes_state, tool.status AS tool_status,
                   run.status AS run_status
            FROM pending_approvals AS approval
            JOIN tool_calls AS tool
              ON tool.run_id = approval.run_id AND tool.tool_call_id = approval.tool_call_id
            JOIN chat_runs AS run ON run.run_id = approval.run_id
            WHERE approval.delivery_mode = 'pause'
              AND approval.status = 'pending'
              AND approval.kind = 'tool_approval'
              AND approval.expires_at IS NOT NULL
              AND approval.expires_at <= ${now}
            ORDER BY approval.expires_at, approval.run_id, approval.tool_call_id
            LIMIT ${EXPIRE_BATCH}`

          const touchedRuns = new Set<string>()
          for (const row of due) {
            if (row.run_status !== "pending" || row.tool_status !== TOOL_STATUS.paused) {
              yield* sql`UPDATE pending_approvals SET expires_at = NULL
                WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
                  AND delivery_mode = 'pause' AND status = 'pending'`
              continue
            }
            const id = { runId: row.run_id, toolCallId: row.tool_call_id }
            const payload = Option.getOrUndefined(optJsonObj(row.payload_json))
            const approvalData =
              payload === undefined
                ? undefined
                : Option.getOrUndefined(optObj(payload["approval_data"]))
            const liveState = approvalData?.["refuse_unattended"] === true
            const connection = isConnectionRequiredData(approvalData)
            const synthetic = liveState
              ? timedOutLiveStateToolResult(id)
              : deferredOnTimeoutToolResult(id, connection)
            const decoded = yield* decodeResult(synthetic, "resolve", id)
            const resultJson = yield* storedResultJson(decoded, undefined).pipe(
              Effect.mapError((cause) =>
                toolError("resolve", "corrupt", "Timed-out tool result is invalid", id, cause)
              )
            )
            const updatedTool = yield* sql<UpdatedToolRow>`
              UPDATE tool_calls SET status = 'completed', result_json = ${resultJson}, ended_at = ${now}
              WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
                AND status = 'paused' RETURNING status`
            if (updatedTool.length !== 1) continue

            if (liveState) {
              const resolutionJson = JSON.stringify({
                approved: false,
                feedback: null,
                timed_out: true
              })
              yield* sql`UPDATE pending_approvals
                SET status = 'rejected', resolved_at = ${now}, expires_at = NULL,
                    resolution_json = ${resolutionJson}
                WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
                  AND delivery_mode = 'pause' AND status = 'pending'`
            } else {
              yield* sql`DELETE FROM pending_approvals
                WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
                  AND delivery_mode = 'pause' AND status = 'pending'`
              const nextPayloadJson = deferredPayloadJson(row.tool_name, row.payload_json)
              yield* sql`INSERT INTO pending_approvals (
                  run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope,
                  preview, diff, status, requested_at, resolved_at, expires_at,
                  result_feedback, kind, payload_json, resolution_json,
                  arguments_json, changes_state, result_json
                ) VALUES (
                  ${row.run_id}, ${row.session_id}, ${row.tool_call_id}, 'deferred',
                  ${row.tool_name}, ${row.action}, ${row.scope}, ${row.preview}, ${row.diff},
                  'pending', ${row.requested_at}, NULL, NULL, NULL, 'tool_approval',
                  ${nextPayloadJson}, NULL, ${row.arguments_json}, ${row.changes_state}, NULL
                )`
              yield* journalAskChange(sql, sessionEvents, {
                kind: "approval_opened",
                runId: row.run_id,
                sessionId: row.session_id,
                toolCallId: row.tool_call_id,
                toolName: row.tool_name
              })
            }

            yield* sql`UPDATE chat_runs SET updated_at = ${now}
              WHERE run_id = ${row.run_id} AND status = 'pending'`
            yield* announceRunAskChange(sql, sessionEvents, row.run_id)
            touchedRuns.add(row.run_id)
          }

          const readyRunIds: Array<string> = []
          for (const runId of touchedRuns) {
            const [siblings] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM pending_approvals
              WHERE run_id = ${runId} AND delivery_mode = 'pause' AND status = 'pending'`
            if ((siblings?.count ?? 0) === 0) readyRunIds.push(runId)
          }

          if (due.length === EXPIRE_BATCH)
            return {
              readyRunIds,
              nextExpiresAt: Date.parse(now)
            } satisfies ExpireToolApprovalsResult

          const [next] = yield* sql<{ readonly due: string | null }>`
            SELECT MIN(expires_at) AS due FROM pending_approvals
            WHERE delivery_mode = 'pause'
              AND status = 'pending'
              AND kind = 'tool_approval'
              AND expires_at IS NOT NULL
              AND expires_at > ${now}`
          return {
            readyRunIds,
            nextExpiresAt: next?.due == null ? undefined : Date.parse(next.due)
          } satisfies ExpireToolApprovalsResult
        })
      )
      .pipe(Effect.mapError(preserveToolError("resolve")))
  })
}
