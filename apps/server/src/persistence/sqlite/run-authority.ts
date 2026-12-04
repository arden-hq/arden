import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import type { Statement as RunAttentionStatement } from "effect/unstable/sql/Statement"
import {
  AGENT_MODE,
  APPROVAL_ASKER,
  APPROVAL_CARD,
  APPROVAL_DIFF,
  APPROVAL_PREVIEW,
  type ApprovalAsker,
  type ApprovalCard,
  type ApprovalDiff,
  type ApprovalPresentation,
  type ApprovalPreview,
  INTERACTION_REFERENCE
} from "@arden-hq/protocol/chat"
import {
  APPROVAL_CONNECTION,
  APPROVAL_TEXT,
  DECISION_DELIVERY,
  type RuleSavedIn,
  RUN_ORIGIN,
  type RunApproval,
  type RunApprovalText,
  type RunApprovalWork,
  type RunMemoryComposition
} from "@arden-hq/protocol/runs"
import { DateTime, Effect, Option, Schema } from "effect"
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { RuleSavedInSchema, RunMemoryContextSchema } from "@arden-hq/protocol/effect/runs"

import type { AgentSessionMetadata } from "../../sessions/agent-mode.js"
import type { PersistenceDeps } from "./deps.js"
import type { StoredInteractionSender } from "../transcript/interaction.js"
import {
  AuthorityHistoryError,
  AuthorityHistoryStore,
  type HistoryPage,
  type HistoryWindow,
  HistoryWindowSchema,
  PERMISSION_HISTORY_KIND,
  type PermissionChange,
  type QuestionDecision,
  type ToolApprovalDecision
} from "../permissions/history.js"
import { CALL_CHANGE_SQL } from "../schema/run-change.js"
import { ChatWriteError } from "../chat/store.js"
import {
  ConnectionRequiredDataSchema,
  isConnectionRequiredData,
  pendingConnectionDecision
} from "../../connections/recovery.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import {
  StoredRunUsageSchema as RunUsageSchema,
  type StoredRunUsage
} from "../runs/stored-result.js"
import { WorkStoreError } from "../work/store.js"
import { assertRunTaskBinding } from "./run-context.js"
import { buildApprovalActions } from "../tools/approval-actions.js"
import { decodeJson, type JsonColumnError } from "./json.js"
import {
  deriveAuthority,
  type ExecutionOwner,
  type RunAuthority,
  RunAuthoritySchema,
  unrecordedAuthority
} from "../../execution/authority.js"
import { executionBudgetExpired } from "./execution-budgets.js"
import { grantFolderOf } from "../permissions/grant-folder.js"
import { meetCapabilities, type RunPolicy, RunPolicySchema } from "../../execution/policy.js"
import { readWorkOwner } from "./automation-rows.js"
import { runMayActSql } from "./run-liveness.js"
import { runPolicyRevoked } from "./run-policy.js"
import { storedApprovalPresentation } from "../tools/approval-draft.js"
import {
  type AgentRequest,
  handedAuthority,
  narrow,
  orphanAgentAuthority
} from "../../execution/delegation.js"
import { type JsonObject, JsonObjectSchema } from "../json.js"
import { type RunContext, RunContextSchema, RunOriginSchema } from "../runs/stored-context.js"
import { writeError } from "./session-rows.js"

interface PermissionChangeRow {
  readonly change_id: number
  readonly permission_kind: PermissionChange["permission_kind"]
  readonly permission_id: string | null
  readonly action: PermissionChange["action"]
  readonly principal: string | null
  readonly subject_kind: string | null
  readonly server_name: string | null
  readonly tool_name: string | null
  readonly argument_count: number | null
  readonly previous_mode: string | null
  readonly next_mode: string | null
  readonly source_question_id: string | null
  readonly source_session_id: string | null
  readonly source_run_id: string | null
  readonly source_tool_call_id: string | null
  readonly occurred_at: string | null
  readonly recorded_at: string
}

interface QuestionDecisionRow extends Omit<QuestionDecision, "choice_ids"> {
  readonly choice_ids_json: string | null
}

const req = <T>(value: T | null, kind: string): T => {
  if (value === null) throw new Error(`Stored ${kind} history is incomplete`)
  return value
}

const permissionChange = (row: PermissionChangeRow): PermissionChange => {
  const source = {
    change_id: row.change_id,
    action: row.action,
    source_question_id: row.source_question_id,
    source_session_id: row.source_session_id,
    source_run_id: row.source_run_id,
    source_tool_call_id: row.source_tool_call_id,
    occurred_at: row.occurred_at,
    recorded_at: row.recorded_at
  }
  switch (row.permission_kind) {
    case PERMISSION_HISTORY_KIND.standing:
      return {
        ...source,
        permission_kind: PERMISSION_HISTORY_KIND.standing,
        permission_id: req(row.permission_id, "standing permission"),
        principal: req(row.principal, "standing permission"),
        server_name: row.server_name,
        tool_name: req(row.tool_name, "standing permission")
      }
    case PERMISSION_HISTORY_KIND.command:
      return {
        ...source,
        permission_kind: PERMISSION_HISTORY_KIND.command,
        permission_id: req(row.permission_id, "command permission"),
        argument_count: req(row.argument_count, "command permission")
      }
    case PERMISSION_HISTORY_KIND.override:
      return {
        ...source,
        permission_kind: PERMISSION_HISTORY_KIND.override,
        tool_name: req(row.tool_name, "tool override"),
        previous_mode: row.previous_mode,
        next_mode: row.next_mode
      }
    case PERMISSION_HISTORY_KIND.rule:
      return {
        ...source,
        permission_kind: PERMISSION_HISTORY_KIND.rule,
        permission_id: req(row.permission_id, "permission rule"),
        principal: req(row.principal, "permission rule"),
        subject_kind: req(row.subject_kind, "permission rule"),
        server_name: row.server_name,
        tool_name: row.tool_name,
        argument_count: row.argument_count,
        previous_mode: row.previous_mode,
        next_mode: row.next_mode
      }
  }
}

const historyErr = (reason: AuthorityHistoryError["reason"], message: string, cause?: unknown) =>
  new AuthorityHistoryError({ reason, message, ...(cause === undefined ? {} : { cause }) })

const decodeChoiceIds = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.NonEmptyString))
)

export const makeAuthorityHistoryStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): AuthorityHistoryStore["Service"] => {
  const paged = <R, E>(
    input: HistoryWindow,
    message: string,
    coverage: HistoryPage<E>["coverage"],
    query: (after: number, limit: number) => Effect.Effect<ReadonlyArray<R>, unknown>,
    decodeRow: (row: R) => E,
    cursorOf: (entry: E) => number
  ): Effect.Effect<HistoryPage<E>, AuthorityHistoryError> =>
    Schema.decodeUnknownEffect(HistoryWindowSchema)(input, { onExcessProperty: "ignore" }).pipe(
      Effect.mapError((cause) => historyErr("invalid", "Invalid history window", cause)),
      Effect.flatMap((window) => {
        const limit = window.limit ?? 50
        return writer
          .snapshot(
            query(window.after ?? 0, limit + 1).pipe(
              Effect.flatMap((rows) =>
                Effect.try(() => rows.slice(0, limit).map(decodeRow)).pipe(
                  Effect.map((entries): HistoryPage<E> => {
                    const last = entries.at(-1)
                    return {
                      entries,
                      next_after: rows.length > limit && last !== undefined ? cursorOf(last) : null,
                      coverage
                    }
                  })
                )
              )
            )
          )
          .pipe(Effect.mapError((cause) => historyErr("storage", message, cause)))
      })
    )

  return AuthorityHistoryStore.of({
    permissionChanges: (input) =>
      paged(
        input,
        "Could not read permission history",
        "migration-baseline-forward",
        (after, limit) =>
          reader<PermissionChangeRow>`
            SELECT * FROM permission_changes WHERE change_id > ${after}
            ORDER BY change_id LIMIT ${limit}`,
        permissionChange,
        (entry) => entry.change_id
      ),
    questionDecisions: (input) =>
      input.questionId.length === 0
        ? Effect.fail(historyErr("invalid", "Question id is required"))
        : paged(
            input,
            "Could not read question decisions",
            "recorded-and-retired-legacy",
            (after, limit) =>
              reader<QuestionDecisionRow>`
                SELECT * FROM question_decisions
                WHERE question_id = ${input.questionId} AND decision_id > ${after}
                ORDER BY decision_id LIMIT ${limit}`,
            ({ choice_ids_json, ...row }): QuestionDecision => ({
              ...row,
              choice_ids: choice_ids_json === null ? null : decodeChoiceIds(choice_ids_json)
            }),
            (entry) => entry.decision_id
          ),
    toolApprovalDecisions: (input) =>
      input.runId.length === 0 || input.toolCallId.length === 0
        ? Effect.fail(historyErr("invalid", "Approval identity is required"))
        : paged(
            input,
            "Could not read approval decisions",
            "recorded-and-retired-legacy",
            (after, limit) =>
              reader<ToolApprovalDecision>`
                SELECT * FROM tool_approval_decisions
                WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId}
                  AND decision_id > ${after} ORDER BY decision_id LIMIT ${limit}`,
            (row) => row,
            (entry) => entry.decision_id
          )
  })
}

type Usage = StoredRunUsage
const empty: Usage = { prompt: 0, completion: 0, total: 0, cache_read: 0, cache_write: 0 }
type Cost = number | "unknown" | "absent"

const unionUsage = (a: Usage, b: Usage): Usage => {
  const prompt = Math.max(a.prompt, b.prompt)
  const completion = Math.max(a.completion, b.completion)
  const cache_read = Math.max(a.cache_read, b.cache_read)
  const cache_write = Math.max(a.cache_write, b.cache_write)
  return {
    prompt,
    completion,
    cache_read,
    cache_write,
    total: prompt + completion + cache_read + cache_write
  }
}

export const DAILY_COST_SUM = `cost = CASE
        WHEN usage_daily.cost IS NULL OR excluded.cost IS NULL THEN NULL
        ELSE usage_daily.cost + excluded.cost
      END`

const account = Effect.fn("RunUsage.account")(function* (sql: SqlClient.SqlClient, runId: string) {
  const [row] = yield* sql<{ readonly accounted: string | null; readonly final: string | null }>`
    SELECT json_extract(metadata_json, '$.accounted_usage') AS accounted,
      json_extract(metadata_json, '$.terminal_result.usage') AS final
    FROM chat_runs WHERE run_id = ${runId}`
  if (!row)
    return yield* new ChatWriteError({
      operation: "checkpoint",
      reason: "not_found",
      message: "Usage Run not found",
      runId
    })
  const previous = row.accounted === null ? empty : yield* decodeJson(RunUsageSchema, row.accounted)
  const final = row.final === null ? empty : yield* decodeJson(RunUsageSchema, row.final)
  const [sampled] = yield* sql<
    Usage & { readonly calls: number; readonly priced: number; readonly spent: number | null }
  >`SELECT coalesce(sum(json_extract(usage_json, '$.prompt')), 0) AS prompt,
      coalesce(sum(json_extract(usage_json, '$.completion')), 0) AS completion,
      coalesce(sum(json_extract(usage_json, '$.cache_read')), 0) AS cache_read,
      coalesce(sum(json_extract(usage_json, '$.cache_write')), 0) AS cache_write,
      coalesce(sum(json_extract(usage_json, '$.total')), 0) AS total,
      count(usage_json) AS calls, count(json_extract(usage_json, '$.cost')) AS priced,
      sum(json_extract(usage_json, '$.cost')) AS spent
    FROM run_model_usage WHERE run_id = ${runId}`
  let sampledCost: Cost = "absent"
  if (sampled !== undefined && sampled.calls > 0)
    sampledCost = sampled.priced === sampled.calls ? (sampled.spent ?? 0) : "unknown"
  const costs: Cost[] = [
    row.accounted !== null ? (previous.cost ?? "unknown") : "absent",
    sampledCost,
    row.final !== null ? (final.cost ?? "unknown") : "absent"
  ]
  const knownCosts = costs.filter((c): c is number => typeof c === "number")
  let cost: Cost = "absent"
  if (costs.includes("unknown")) cost = "unknown"
  else if (knownCosts.length > 0) cost = Math.max(...knownCosts)
  const tokens = unionUsage(previous, unionUsage(sampled ?? empty, final))
  const current: Usage = typeof cost === "number" ? { ...tokens, cost } : tokens
  const prevCost = typeof previous.cost === "number" ? previous.cost : 0
  yield* sql`INSERT INTO usage_daily (
      day, space_id, origin, session_type, model_id, kind,
      total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
    ) SELECT date(r.started_at), coalesce(s.space_id, ''),
      CASE WHEN s.origin_automation_id IS NOT NULL
        OR json_extract(r.metadata_json, '$.automation') IS NOT NULL THEN 'automation' ELSE 'user' END,
      s.session_type, coalesce(r.model_id, ''), 'chat',
      ${current.total - previous.total}, ${current.completion - previous.completion},
      ${current.cache_read - previous.cache_read}, ${current.cache_write - previous.cache_write},
      ${row.accounted === null ? 1 : 0}, ${typeof cost === "number" ? cost - prevCost : null}
    FROM chat_runs r JOIN sessions s ON s.session_id = r.session_id WHERE r.run_id = ${runId}
    ON CONFLICT (day, space_id, origin, session_type, model_id, kind) DO UPDATE SET
      total_tokens = total_tokens + excluded.total_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
      cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
      runs = runs + excluded.runs, ${sql.literal(DAILY_COST_SUM)}`
  yield* sql`UPDATE chat_runs
    SET metadata_json = json_set(metadata_json, '$.accounted_usage', json(${JSON.stringify(current)}))
    WHERE run_id = ${runId}`
  yield* sql`UPDATE execution_budgets SET tokens_used = tokens_used + ${current.total - previous.total}
    WHERE budget_id = COALESCE(
      (SELECT budget.budget_id FROM chat_runs AS run
        JOIN execution_budgets AS budget
          ON budget.task_item_id = json_extract(run.metadata_json, '$.run_context.task.item_id')
        WHERE run.run_id = ${runId}),
      (SELECT json_extract(metadata_json, '$.run_policy.budget_id') FROM chat_runs WHERE run_id = ${runId})
    )`
})

export const recordModelRunUsage = Effect.fn("RunUsage.recordResponse")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly runId: string
    readonly sampleId: string
    readonly usage: Usage
    readonly servedModel?: string | undefined
    readonly stopReason?: string | undefined
  }
) {
  const encoded = JSON.stringify(input.usage)
  const [existing] = yield* sql<{ readonly usage_json: string | null }>`
    SELECT usage_json FROM run_model_usage
    WHERE run_id = ${input.runId} AND sample_id = ${input.sampleId}`
  if (existing?.usage_json != null) {
    if (existing.usage_json === encoded) return
    return yield* new ChatWriteError({
      operation: "checkpoint",
      reason: "invalid",
      message: "A usage receipt cannot change",
      runId: input.runId
    })
  }
  const respondedAt = DateTime.formatIso(yield* DateTime.now)
  const servedModel = input.servedModel ?? null
  const stopReason = input.stopReason ?? null
  yield* sql`INSERT INTO run_model_usage (run_id, sample_id, usage_json, responded_at, served_model, stop_reason)
    VALUES (${input.runId}, ${input.sampleId}, ${encoded}, ${respondedAt}, ${servedModel}, ${stopReason})
    ON CONFLICT (run_id, sample_id) DO UPDATE SET
      usage_json = excluded.usage_json, responded_at = excluded.responded_at,
      served_model = excluded.served_model, stop_reason = excluded.stop_reason
      WHERE run_model_usage.usage_json IS NULL`
  yield* account(sql, input.runId)
})

export const recordFinalRunUsage = (
  sql: SqlClient.SqlClient,
  runId: string
): Effect.Effect<undefined, JsonColumnError | SqlError | ChatWriteError, never> =>
  account(sql, runId)

export interface ApprovalRow {
  readonly run_id: string
  readonly session_id: string
  readonly destination_session_id: string
  readonly work_json: string | null
  readonly tool_call_id: string
  readonly source?: "run" | "deferred"
  readonly tool_name: string
  readonly action: string
  readonly scope: string
  readonly preview: string | null
  readonly diff: string | null
  readonly requested_at: string
  readonly kind: string
  readonly payload_json: string | null
}

const text = (payload: Readonly<Record<string, unknown>>, field: string): string | null =>
  typeof payload[field] === "string" ? payload[field] : null

export const decodeRunApproval = Effect.fn("decodeRunApproval")(function* (row: ApprovalRow) {
  const payload = yield* decodeJson(JsonObjectSchema, row.payload_json ?? "{}")
  const data = payload.approval_data
  const connection = isConnectionRequiredData(data)
    ? pendingConnectionDecision(
        { runId: row.run_id, sessionId: row.session_id, toolCallId: row.tool_call_id },
        yield* Schema.decodeUnknownEffect(ConnectionRequiredDataSchema)(data),
        row.source ?? "run"
      ).snapshot
    : null
  const kind = connection ? "integration_connection" : row.kind
  const presentation = storedApprovalPresentation(payload.presentation)
  const rulePlaces = storedRulePlaces(payload)
  const canAttachFolderToSpace = payload.can_attach_folder_to_space === true
  const source = row.source === DECISION_DELIVERY.deferred ? "deferred" : "run"
  return {
    at: row.requested_at,
    run_id: row.run_id,
    session_id: row.session_id,
    destination_session_id: row.destination_session_id,
    asker: askerOf(row.work_json),
    tool_call_id: row.tool_call_id,
    decision_delivery:
      row.source === DECISION_DELIVERY.deferred
        ? DECISION_DELIVERY.deferred
        : DECISION_DELIVERY.blocking,
    kind,
    connection:
      connection === null
        ? { kind: APPROVAL_CONNECTION.none }
        : { kind: APPROVAL_CONNECTION.connection, connection },
    tool_name: row.tool_name,
    action: row.action,
    preview: approvalPreview(row.preview),
    diff: approvalDiff(row.diff),
    description: approvalText(text(payload, "description")),
    detail: approvalText(text(payload, "detail")),
    subject: approvalText(
      connection?.label ?? (kind === "subagent_result" ? text(payload, "task") : null)
    ),
    card: approvalCard(presentation),
    rule_places: rulePlaces,
    can_attach_folder_to_space: canAttachFolderToSpace,
    grant_folder: grantFolderOf(row.tool_name, data),
    actions: buildApprovalActions({
      toolName: row.tool_name,
      action: row.action,
      kind,
      source,
      preview: row.preview,
      diff: row.diff,
      presentation,
      rulePlaces,
      canAttachFolderToSpace
    })
  } satisfies RunApproval
})

const approvalText = (value: string | null): RunApprovalText =>
  value === null ? { kind: APPROVAL_TEXT.none } : { kind: APPROVAL_TEXT.text, text: value }

const RulePlacesSchema = Schema.Array(RuleSavedInSchema)
const decodeOrigin = Schema.decodeUnknownOption(Schema.fromJsonString(RunOriginSchema))

export const storedRulePlaces = (payload: JsonObject): ReadonlyArray<RuleSavedIn> =>
  Option.getOrElse(Schema.decodeUnknownOption(RulePlacesSchema)(payload["rule_places"]), () => [])

export const workOf = (json: string | null): RunApprovalWork | null => {
  const origin = Option.getOrUndefined(decodeOrigin(json))
  if (origin?.kind === RUN_ORIGIN.task) return { kind: "task", item_id: origin.item_id }
  if (origin?.kind === RUN_ORIGIN.automation)
    return { kind: "automation", automation_id: origin.automation_id }
  return null
}

export const askerOf = (json: string | null): ApprovalAsker => {
  const work = workOf(json)
  return work === null ? { kind: APPROVAL_ASKER.chat } : { kind: APPROVAL_ASKER.work, work }
}

export const approvalPreview = (value: string | null): ApprovalPreview =>
  value === null ? { kind: APPROVAL_PREVIEW.none } : { kind: APPROVAL_PREVIEW.preview, text: value }

export const approvalDiff = (patch: string | null): ApprovalDiff =>
  patch === null ? { kind: APPROVAL_DIFF.none } : { kind: APPROVAL_DIFF.diff, patch }

export const approvalCard = (presentation: ApprovalPresentation | undefined): ApprovalCard =>
  presentation === undefined
    ? { kind: APPROVAL_CARD.plain }
    : { kind: APPROVAL_CARD.presented, presentation }

export const recordBlockedAutomationInTransaction = Effect.fn(
  "RunSidecars.recordBlockedAutomation"
)(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly runId: string
    readonly sessionId: string
    readonly kind: string
    readonly reason: string
    readonly updatedAt: string
  }
) {
  const outcome = JSON.stringify({ status: "blocked", kind: input.kind, reason: input.reason })
  yield* sql`INSERT INTO run_sidecars (
      run_id, session_id, context_manifest_json, source_refs_json, evidence_json, updated_at
    ) VALUES (${input.runId}, ${input.sessionId}, '[]', '[]',
      json_object('automation_outcome', json(${outcome})), ${input.updatedAt})
    ON CONFLICT(run_id) DO UPDATE SET
      evidence_json = json_set(run_sidecars.evidence_json, '$.automation_outcome', json(${outcome})),
      updated_at = excluded.updated_at`
})

export const deleteRunSidecarsBySessionInTransaction = Effect.fn("RunSidecars.deleteBySession")(
  function* (sql: SqlClient.SqlClient, sessionId: string) {
    yield* sql`DELETE FROM run_sidecars WHERE session_id = ${sessionId}`
  }
)

const MemoryContextJson = Schema.fromJsonString(Schema.Array(RunMemoryContextSchema))
const CompositionJson = Schema.fromJsonString(RunMemoryContextSchema)

export const readMemoryContext = Effect.fn("RunSidecars.readMemoryContext")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [row] = yield* sql<{ readonly context_manifest_json: string }>`
    SELECT context_manifest_json FROM run_sidecars WHERE run_id = ${runId}`
  return row === undefined
    ? []
    : yield* Schema.decodeUnknownEffect(MemoryContextJson)(row.context_manifest_json)
})

export const recordMemoryContextInTransaction = Effect.fn("RunSidecars.recordMemoryContext")(
  function* (
    sql: SqlClient.SqlClient,
    input: {
      readonly runId: string
      readonly sessionId: string
      readonly context: RunMemoryComposition
    }
  ) {
    const record = yield* readMemoryContext(sql, input.runId)
    const last = record.at(-1)
    if (last === undefined && input.context.sources.length === 0) return
    const encode = Schema.encodeEffect(CompositionJson)
    if (last !== undefined && (yield* encode(last)) === (yield* encode(input.context))) return
    const encoded = yield* Schema.encodeEffect(MemoryContextJson)([...record, input.context])
    const updatedAt = DateTime.formatIso(yield* DateTime.now)
    yield* sql`INSERT INTO run_sidecars (
        run_id, session_id, context_manifest_json, source_refs_json, evidence_json, updated_at
      ) VALUES (${input.runId}, ${input.sessionId}, ${encoded}, '[]', '{}', ${updatedAt})
      ON CONFLICT(run_id) DO UPDATE SET
        context_manifest_json = excluded.context_manifest_json, updated_at = excluded.updated_at`
  }
)

export const failureNeedsOwner = (sql: SqlClient.SqlClient): RunAttentionStatement<Row> => sql`(
  ending.status = 'failed' AND ending.decided = 1 AND ending.place_kind <> 'parent'
  AND (ending.purpose <> 'chat'
    OR json_extract(chat.metadata_json, '$.run_context.task.item_id') IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM space_task_events AS retry
    WHERE retry.run_ref = ending.run_id AND retry.event_type = 'retry_scheduled')
)`

export const assertRunTaskAuthority = Effect.fn("RunContext.assertTaskAuthority")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  itemId?: string
) {
  const { taskItemId } = yield* assertRunTaskBinding(sql, runId, itemId)
  const acting = yield* sql`SELECT 1 FROM chat_runs AS run
    WHERE run.run_id = ${runId} AND ${runMayActSql(sql, "run")}`.pipe(
    Effect.mapError(
      (cause) =>
        new WorkStoreError({ reason: "storage", message: "Could not inspect Run authority", cause })
    )
  )
  if (acting.length === 0)
    return yield* new WorkStoreError({
      reason: "conflict",
      message: "This Run no longer has authority for that action"
    })
  return taskItemId
})

export const callChange = (sql: SqlClient.SqlClient): Statement.Fragment =>
  sql.literal(CALL_CHANGE_SQL)

export const HANDOFF_SENDER = { continuation: "continuation", delegation: "delegation" } as const
type HandoffSender = (typeof HANDOFF_SENDER)[keyof typeof HANDOFF_SENDER]

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(RunAuthoritySchema))

export const storedAuthority = (json: string | null): RunAuthority | undefined =>
  json === null ? undefined : Option.getOrUndefined(decodeStored(json))

export const readRunAuthority = Effect.fn("RunAuthority.read")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [row] = yield* sql<{ readonly authority_json: string | null }>`
    SELECT authority_json FROM chat_runs WHERE run_id = ${runId}`
  return storedAuthority(row?.authority_json ?? null)
})

const executionOwner = Effect.fn("RunAuthority.executionOwner")(function* (
  sql: SqlClient.SqlClient,
  key: string | null
) {
  if (key === null) return null
  const owner = yield* readWorkOwner(sql, key).pipe(
    Effect.catchIf(Schema.isSchemaError, () => Effect.succeed(undefined))
  )
  if (owner === undefined) return null
  return owner.kind === JOB_SUBJECT_KIND.automation
    ? ({
        kind: owner.kind,
        key: owner.key,
        purpose: owner.purpose,
        handler: owner.authored.handler
      } satisfies ExecutionOwner)
    : ({ kind: owner.kind, key: owner.key, spaceId: owner.spaceId } satisfies ExecutionOwner)
})

export const spawnerRun = (
  sql: SqlClient.SqlClient,
  sessionId: string
): Effect.Effect<string | undefined, SqlError, never> =>
  sql<{ readonly parent_run_id: string | null }>`
    SELECT parent_run_id FROM sessions WHERE session_id = ${sessionId}`.pipe(
    Effect.map((rows) => rows[0]?.parent_run_id ?? undefined)
  )

const agentRequest = (
  input: {
    readonly sessionId: string
    readonly context: RunContext
    readonly agent: AgentSessionMetadata | null
  },
  parentRunId: string
): AgentRequest => ({
  mode: input.agent?.mode ?? "work",
  sessionId: input.sessionId,
  parentRunId,
  workspaceRoot:
    input.agent?.mode === AGENT_MODE.code ? (input.agent.workspace?.root ?? null) : null,
  taskItemId: input.context.task?.item_id ?? null
})

export const delegateAuthority = Effect.fn("RunAuthority.delegate")(function* (
  sql: SqlClient.SqlClient,
  parentRunId: string,
  request: AgentRequest
) {
  const parent = yield* readRunAuthority(sql, parentRunId)
  return parent === undefined ? orphanAgentAuthority(request) : narrow(parent, request)
})

export const admissionAuthority = Effect.fn("RunAuthority.admission")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly chatAutomationId: string | null
    readonly context: RunContext
    readonly policy: RunPolicy
    readonly agent: AgentSessionMetadata | null
    readonly source?: { readonly kind: HandoffSender; readonly runId: string }
  }
) {
  if (input.source?.kind === HANDOFF_SENDER.continuation) {
    const authority = yield* readRunAuthority(sql, input.source.runId)
    if (authority === undefined)
      return yield* writeError("start", "invalid", "The parent task's authority is unavailable")
    return authority
  }
  let own: RunAuthority
  if (input.agent !== null) {
    const parentRunId = yield* spawnerRun(sql, input.sessionId)
    own =
      parentRunId === undefined
        ? unrecordedAuthority(input.sessionId)
        : yield* delegateAuthority(sql, parentRunId, agentRequest(input, parentRunId))
  } else {
    const { origin } = input.context
    own = deriveAuthority({
      sessionId: input.sessionId,
      context: input.context,
      policy: input.policy,
      originOwner: yield* executionOwner(
        sql,
        origin.kind === RUN_ORIGIN.automation ? origin.automation_id : null
      ),
      chatOwner: yield* executionOwner(sql, input.chatAutomationId)
    })
  }
  if (input.source === undefined) return own
  const sender = yield* readRunAuthority(sql, input.source.runId)
  const request = agentRequest(input, input.source.runId)
  return sender === undefined
    ? orphanAgentAuthority(request)
    : handedAuthority(sender, own, request)
})

export const handoffSender = Effect.fn("RunAuthority.handoffSender")(function* (
  sql: SqlClient.SqlClient,
  sender: StoredInteractionSender | undefined,
  sessionId: string
) {
  if (
    sender?.kind !== INTERACTION_KIND.message ||
    sender.from.source !== INTERACTION_SOURCE.agent ||
    sender.caused_by?.type !== INTERACTION_REFERENCE.toolCall
  )
    return undefined
  const [row] = yield* sql<{
    readonly run_id: string
    readonly policy: string | null
    readonly parent_session_id: string | null
    readonly parent_run_id: string | null
    readonly tool_name: string
  }>`SELECT call.run_id, call.tool_name, json_extract(run.metadata_json, '$.run_policy') AS policy,
      source.parent_session_id, source.parent_run_id
    FROM tool_calls AS call
    JOIN sessions AS source ON source.session_id = call.session_id
    JOIN chat_runs AS run ON run.run_id = call.run_id
    WHERE source.public_ref = ${sender.from.id} AND call.tool_call_id = ${sender.caused_by.id}
    ORDER BY call.started_at DESC LIMIT 1`
  if (row?.policy == null)
    return yield* writeError(
      "start",
      "invalid",
      "An agent's message must come from a recorded tool call",
      {
        sessionId
      }
    )
  const parent =
    row.parent_session_id === sessionId && row.parent_run_id !== null
      ? (yield* sql<{ readonly policy: string; readonly context: string; readonly ended: number }>`
          SELECT json_extract(metadata_json, '$.run_policy') AS policy,
            json_extract(metadata_json, '$.run_context') AS context,
            (${runPolicyRevoked(sql, sql`metadata_json`, sql`session_id`, false)}
              OR ${executionBudgetExpired(sql, sql`metadata_json`)}) AS ended
          FROM chat_runs WHERE run_id = ${row.parent_run_id} AND session_id = ${sessionId}`)[0]
      : undefined
  if (row.parent_run_id !== null && parent !== undefined && !parent.ended) {
    return {
      kind: HANDOFF_SENDER.continuation,
      runId: row.parent_run_id,
      policy: yield* decodeJson(RunPolicySchema, parent.policy),
      context: yield* decodeJson(RunContextSchema, parent.context)
    }
  }
  return {
    kind: HANDOFF_SENDER.delegation,
    runId: row.run_id,
    tool: row.tool_name,
    policy: yield* decodeJson(RunPolicySchema, row.policy)
  }
})

export const handedPolicy = (
  own: RunPolicy,
  sender: { readonly policy: RunPolicy } | undefined
): RunPolicy =>
  sender === undefined
    ? own
    : { ...own, capabilities: meetCapabilities(own.capabilities, sender.policy.capabilities) }
