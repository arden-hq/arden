import { DateTime, Effect, Option, Schema } from "effect"
import {
  MESSAGE_PREVIEW,
  NO_RECOVERY,
  type ScriptExecution,
  WORKFLOW_EFFECT,
  WORKFLOW_PREVIEW,
  WORKFLOW_STATUS,
  type WorkflowEffectDisposition,
  type WorkflowError,
  type WorkflowSourceRef
} from "@arden-hq/protocol/workflows"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqlClient } from "effect/unstable/sql"
import { WorkflowErrorSchema } from "@arden-hq/protocol/effect/workflows"
import { isActiveRunStatus, RUN_STATUS } from "@arden-hq/protocol/runs"
import { sha256Hex } from "@arden-hq/std/hash"

import type { Backfill } from "./backfills/backfill.js"
import type { PersistenceDeps } from "./deps.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { nextPendingAttemptAt } from "./delivery-due.js"
import {
  MAX_SCRIPT_RESULT_ATTEMPTS,
  SCRIPT_DELIVERY_DEFERRAL,
  type ScriptResultDeferral,
  type ScriptResultDelivery,
  ScriptResultError,
  type ScriptResultPayload,
  ScriptResultPayloadSchema,
  ScriptResults
} from "../scripts/results.js"
import {
  RETRY_VERDICT,
  type RetryVerdict,
  ScriptJournalError,
  type ScriptOrigin
} from "../scripts/journal.js"
import { StoredMessageEnvelopeSchema } from "../transcript/model.js"
import { TOOL_STATUS, type ToolStatus } from "./status-sets.js"
import { boundedSourceRefs } from "../workflows/source-refs.js"
import { decodeJson } from "./json.js"
import { journalRunIdSql } from "./journal-retention.js"
import { keyMessageJson } from "./chat-transcript.js"
import { loadFullResult, OMITTING_ROW_SQL } from "./tool-rows.js"
import { nextOutboxRetry, OUTBOX_RETRY_DECISION } from "../../runtime/outbox.js"
import { runCancellationRequested } from "./run-cause.js"
import { scriptResultText } from "../workflows/script-identity.js"
import { settleUnstartedToolWorkForTerminalInTransaction } from "./tool-receipts.js"
import {
  type ScriptRecord,
  type ScriptSettlement,
  ScriptStore,
  ScriptStoreError
} from "../scripts/store.js"
import { workflowDeliveryClientId } from "../chat/workflow-delivery.js"

export const CALL_CHANGE = {
  none: "none",
  arden: "arden",
  applied: "applied",
  uncertain: "uncertain"
} as const
export type CallChange = (typeof CALL_CHANGE)[keyof typeof CALL_CHANGE]

export const NESTED_RETRY = { reuse: "reuse", rerun: "rerun", refuse: "refuse" } as const
type NestedRetry = (typeof NESTED_RETRY)[keyof typeof NESTED_RETRY]

export const callEffect = (change: CallChange): WorkflowEffectDisposition => {
  if (change === CALL_CHANGE.applied) return "applied"
  return change === CALL_CHANGE.uncertain ? "unknown" : "none"
}

export const mergeEffectDisposition = (
  a: WorkflowEffectDisposition,
  b: WorkflowEffectDisposition
): WorkflowEffectDisposition => {
  if (a === WORKFLOW_EFFECT.applied || b === WORKFLOW_EFFECT.applied) return "applied"
  if (a === WORKFLOW_EFFECT.unknown || b === WORKFLOW_EFFECT.unknown) return "unknown"
  if (a === WORKFLOW_EFFECT.no_op || b === WORKFLOW_EFFECT.no_op) return "no_op"
  return "none"
}

type UnsafeEffect = "applied" | "unknown"
const isUnsafeEffect = (e: WorkflowEffectDisposition): e is UnsafeEffect =>
  e === WORKFLOW_EFFECT.applied || e === WORKFLOW_EFFECT.unknown

export interface ScriptChildId {
  readonly key: string
  readonly launch: number | undefined
}

export const nextLaunch = (children: ReadonlyArray<Pick<ScriptChild, "id">>): number =>
  children.reduce((next, child) => Math.max(next, (child.id.launch ?? -1) + 1), 0)

export const SCRIPT_CHILD_RUN = {
  active: "active",
  completed: "completed",
  failed: "failed",
  interrupted: "interrupted",
  cancelled: "cancelled",
  missing: "missing"
} as const

type ScriptChildRun =
  | { readonly status: typeof SCRIPT_CHILD_RUN.active | typeof SCRIPT_CHILD_RUN.missing }
  | { readonly status: typeof SCRIPT_CHILD_RUN.completed; readonly text: string | undefined }
  | {
      readonly status:
        | typeof SCRIPT_CHILD_RUN.failed
        | typeof SCRIPT_CHILD_RUN.interrupted
        | typeof SCRIPT_CHILD_RUN.cancelled
    }

export const scriptChildRun = (
  runStatus: string | undefined,
  text: string | undefined
): ScriptChildRun => {
  if (runStatus === undefined) return { status: "missing" }
  if (runStatus === RUN_STATUS.completed) return { status: "completed", text }
  if (runStatus === RUN_STATUS.interrupted || runStatus === RUN_STATUS.cancelled)
    return { status: runStatus }
  return { status: isActiveRunStatus(runStatus) ? "active" : "failed" }
}

export interface ScriptChild {
  readonly toolCallId: string
  readonly id: ScriptChildId
  readonly run: ScriptChildRun
  readonly effect: WorkflowEffectDisposition
  readonly sourceRefs: ReadonlyArray<WorkflowSourceRef>
}

export type OutputVerdict =
  | { readonly valid: true; readonly value: Schema.Json }
  | { readonly valid: false }

export const AGENT_REUSE = { reuse: "reuse", launch: "launch", refuse: "refuse" } as const

type AgentReuseDecision =
  | {
      readonly kind: typeof AGENT_REUSE.reuse
      readonly toolCallId: string
      readonly value: Schema.Json
    }
  | {
      readonly kind: typeof AGENT_REUSE.launch
      readonly because: "first" | "retry" | "output_missing"
    }
  | {
      readonly kind: typeof AGENT_REUSE.refuse
      readonly toolCallId: string
      readonly effect: UnsafeEffect
    }

export const agentReuseDecision = (
  children: ReadonlyArray<ScriptChild>,
  check: (text: string) => OutputVerdict
): AgentReuseDecision => {
  for (const child of [...children].reverse()) {
    if (child.run.status !== SCRIPT_CHILD_RUN.completed || child.run.text === undefined) continue
    const verdict = check(child.run.text)
    if (verdict.valid) return { kind: "reuse", toolCallId: child.toolCallId, value: verdict.value }
  }
  const unsafe = children.find((c): c is ScriptChild & { readonly effect: UnsafeEffect } =>
    isUnsafeEffect(c.effect)
  )
  if (unsafe !== undefined)
    return { kind: "refuse", toolCallId: unsafe.toolCallId, effect: unsafe.effect }
  if (children.length === 0) return { kind: "launch", because: "first" }
  const missing = children.some(
    (c) => c.run.status === SCRIPT_CHILD_RUN.completed && c.run.text === undefined
  )
  return { kind: "launch", because: missing ? "output_missing" : "retry" }
}

export interface NestedCall {
  readonly status: ToolStatus
  readonly isError: boolean
  readonly change: CallChange
}

export const nestedRetryDecision = (call: NestedCall): NestedRetry => {
  if (call.status === TOOL_STATUS.completed && !call.isError) return "reuse"
  if (call.status === TOOL_STATUS.ready || call.status === TOOL_STATUS.paused) return "rerun"
  return isUnsafeEffect(callEffect(call.change)) ? "refuse" : "rerun"
}

export const nestedRerunId = (base: string, attempt: number): string => `${base}:r${attempt}`

export interface NestedRun {
  readonly base: string
  readonly attempt: number
}

export const nestedRuns = <A extends { readonly toolCallId: string }>(
  calls: ReadonlyArray<A>,
  attempts: number
): ReadonlyArray<A & NestedRun> => {
  const reruns = new Map<string, NestedRun>()
  for (const call of calls)
    for (let attempt = 1; attempt <= attempts; attempt += 1)
      reruns.set(nestedRerunId(call.toolCallId, attempt), { base: call.toolCallId, attempt })
  return calls.map((call) => ({
    ...call,
    ...(reruns.get(call.toolCallId) ?? { base: call.toolCallId, attempt: 1 })
  }))
}

export const latestNestedRuns = <A extends NestedRun>(
  calls: ReadonlyArray<A>
): ReadonlyArray<A> => {
  const latest = new Map<string, A>()
  for (const call of calls) {
    const prior = latest.get(call.base)
    if (prior === undefined || call.attempt > prior.attempt) latest.set(call.base, call)
  }
  return [...latest.values()]
}

export const retryVerdict = (input: {
  readonly children: ReadonlyArray<ScriptChild>
  readonly nested: ReadonlyArray<NestedCall & NestedRun & { readonly toolCallId: string }>
}): RetryVerdict => {
  const latestChild = new Map(input.children.map((c) => [c.id.key, c]))
  const agents = input.children.reduce<WorkflowEffectDisposition>(
    (eff, c) =>
      latestChild.get(c.id.key)?.run.status === SCRIPT_CHILD_RUN.completed
        ? eff
        : mergeEffectDisposition(eff, c.effect),
    "none"
  )
  if (isUnsafeEffect(agents)) return { kind: RETRY_VERDICT.refuse, effect: agents }
  const refused = latestNestedRuns(input.nested).find(
    (call) => nestedRetryDecision(call) === NESTED_RETRY.refuse
  )
  if (refused === undefined) return { kind: RETRY_VERDICT.allow }
  const effect = callEffect(refused.change)
  return {
    kind: RETRY_VERDICT.refuse,
    effect: effect === WORKFLOW_EFFECT.applied ? WORKFLOW_EFFECT.applied : WORKFLOW_EFFECT.unknown
  }
}

const scriptResultDeliveryId = (script: {
  readonly workflowRef: string
  readonly attempt: number
}) => sha256Hex(`script-result:${script.workflowRef}:${script.attempt}`)

const resultErr = (reason: ScriptResultError["reason"], message: string) => (cause: unknown) =>
  new ScriptResultError({ reason, message, cause })

export const makeScriptResults = ({
  writer
}: Pick<PersistenceDeps, "writer">): ScriptResults["Service"] => {
  const sql = writer.sql
  return ScriptResults.of({
    pending: Effect.fn("ScriptResults.pending")(function* (limit: number) {
      const now = DateTime.formatIso(yield* DateTime.now)
      const rows = yield* sql<{
        readonly delivery_id: string
        readonly body: string
        readonly payload: string
      }>`SELECT delivery.delivery_id, delivery.body, delivery.payload
        FROM automation_deliveries AS delivery
        JOIN sessions AS session ON session.session_id = json_extract(delivery.payload, '$.sessionId')
        WHERE delivery.status = 'pending' AND json_extract(delivery.payload, '$.kind') = 'script_result'
          AND delivery.attempt_count < ${MAX_SCRIPT_RESULT_ATTEMPTS}
          AND (delivery.next_attempt_at IS NULL OR delivery.next_attempt_at <= ${now})
        ORDER BY delivery.created_at, delivery.delivery_id LIMIT ${limit}`.pipe(
        Effect.mapError(resultErr("storage", "Could not load pending script results"))
      )
      return yield* Effect.forEach(rows, (row) =>
        decodeJson(ScriptResultPayloadSchema, row.payload).pipe(
          Effect.map((payload): ScriptResultDelivery => ({
            deliveryId: row.delivery_id,
            body: row.body,
            payload
          })),
          Effect.mapError(resultErr("corrupt", "Stored script result is corrupt"))
        )
      )
    }),
    nextAttemptAt: (asOf) =>
      nextPendingAttemptAt(
        sql,
        sql`json_extract(payload, '$.kind') = 'script_result' AND attempt_count < ${MAX_SCRIPT_RESULT_ATTEMPTS}`,
        asOf
      ).pipe(Effect.mapError(resultErr("storage", "Could not read the next script result retry"))),
    admitted: Effect.fn("ScriptResults.admitted")(function* (delivery: ScriptResultDelivery) {
      const id = { workflowRef: delivery.payload.workflowRef, attempt: delivery.payload.attempt }
      const clientId = workflowDeliveryClientId(id)
      const [row] = yield* sql<{ readonly message_json: string | null }>`
        SELECT ${keyMessageJson(sql, "receipt")} AS message_json
        FROM chat_idempotency_keys AS receipt
        WHERE session_id = ${delivery.payload.sessionId} AND client_id = ${clientId} LIMIT 1`.pipe(
        Effect.mapError(resultErr("storage", "Could not inspect script result admission"))
      )
      if (row?.message_json == null) return false
      const msg = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
        Effect.mapError(resultErr("corrupt", "Stored script result admission is corrupt"))
      )
      const stamped = msg.workflow_delivery
      return (
        typeof stamped === "object" &&
        stamped !== null &&
        !Array.isArray(stamped) &&
        msg.role === ROLE.interaction &&
        msg.message_id === clientId &&
        msg.client_id === clientId &&
        "workflow_ref" in stamped &&
        stamped.workflow_ref === id.workflowRef &&
        "attempt" in stamped &&
        stamped.attempt === id.attempt
      )
    }),
    markDelivered: Effect.fn("ScriptResults.markDelivered")(
      function* (deliveryId: string) {
        const now = DateTime.formatIso(yield* DateTime.now)
        yield* writer.run(
          sql`UPDATE automation_deliveries SET status = 'delivered', delivered_at = ${now}
            WHERE delivery_id = ${deliveryId} AND status = 'pending'`
        )
      },
      Effect.mapError(resultErr("storage", "Could not mark a script result delivered"))
    ),
    text: (script) =>
      sql<{ readonly body: string }>`
        SELECT body FROM automation_deliveries WHERE delivery_id = ${scriptResultDeliveryId(script)}`.pipe(
        Effect.map((rows) => rows[0]?.body),
        Effect.mapError(resultErr("storage", "Could not read a script result"))
      ),
    defer: Effect.fn("ScriptResults.defer")(
      function* (input: {
        readonly deliveryId: string
        readonly error: string
        readonly permanent?: boolean
      }) {
        return yield* writer.transact(
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now)
            const [row] = yield* sql<{ readonly attempt_count: number }>`
              SELECT attempt_count FROM automation_deliveries
              WHERE delivery_id = ${input.deliveryId} AND status = 'pending'`
            const next = (row?.attempt_count ?? 0) + 1
            const decision = nextOutboxRetry(
              Date.parse(now),
              input.permanent === true ? Math.max(next, MAX_SCRIPT_RESULT_ATTEMPTS) : next,
              MAX_SCRIPT_RESULT_ATTEMPTS
            )
            const deferral: ScriptResultDeferral =
              decision.kind === OUTBOX_RETRY_DECISION.deadLetter
                ? { kind: SCRIPT_DELIVERY_DEFERRAL.abandoned, attempts: decision.attempt }
                : {
                    kind: SCRIPT_DELIVERY_DEFERRAL.retrying,
                    attempts: decision.attempt,
                    nextAttemptAt: decision.nextAttemptAt
                  }
            yield* sql`UPDATE automation_deliveries SET attempt_count = ${deferral.attempts},
                next_attempt_at = ${deferral.kind === SCRIPT_DELIVERY_DEFERRAL.retrying ? deferral.nextAttemptAt : null},
                last_error = ${input.error.slice(0, 2_000)}
              WHERE delivery_id = ${input.deliveryId} AND status = 'pending'`
            return deferral
          })
        )
      },
      Effect.mapError(resultErr("storage", "Could not record a failed script result delivery"))
    )
  })
}

const ProgressSchema = Schema.Struct({
  kind: Schema.Literals(["code_mode", "dynamic_workflow"]),
  attempt: Schema.optionalKey(Schema.Int),
  detached: Schema.optionalKey(Schema.Struct({ attempt: Schema.Int })),
  phases: Schema.optionalKey(Schema.Array(Schema.String)),
  phase_entries: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
  agents: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Json))),
  tools: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Json)))
})

export const readScriptExecutions = Effect.fn("ScriptJournal.executions")(
  function* (sql: SqlClient.SqlClient, origin: ScriptOrigin) {
    const [saved] = yield* sql<{ readonly progress_json: string | null }>`
      SELECT progress_json FROM code_mode_scripts
      WHERE origin_run_id = ${origin.originRunId} AND origin_tool_call_id = ${origin.originToolCallId}`
    if (saved?.progress_json != null) {
      const decoded = yield* decodeJson(
        Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Json)),
        saved.progress_json
      ).pipe(
        Effect.mapError(
          (cause) => new ScriptJournalError({ message: "Stored script progress is corrupt", cause })
        )
      )
      return Object.entries(decoded)
        .map(([attempt, data]) => ({ attempt: Number(attempt), data }))
        .filter((e) => Number.isSafeInteger(e.attempt) && e.attempt > 0)
        .sort((a, b) => a.attempt - b.attempt)
    }
    const rows = yield* sql<{ readonly data: string; readonly omitting_json: string | null }>`
      SELECT json_extract(result_json, '$.data') AS data, ${sql.literal(OMITTING_ROW_SQL)} AS omitting_json
      FROM tool_calls WHERE run_id = ${origin.originRunId} AND tool_call_id = ${origin.originToolCallId}
      UNION ALL
      SELECT json_extract(data_json, '$.data') AS data, NULL AS omitting_json FROM (
        SELECT data_json FROM journal_records
        WHERE stream_id = (SELECT session_id FROM chat_runs WHERE run_id = ${origin.originRunId})
          AND event_type = 'TOOL_CALL_PROGRESS'
          AND json_extract(data_json, '$.tool_call_id') = ${origin.originToolCallId}
          AND ${journalRunIdSql(sql)} = ${origin.originRunId}
        ORDER BY sequence
      )`
    const attempts = new Map<number, ScriptExecution>()
    for (const row of rows) {
      const full =
        row.omitting_json === null
          ? undefined
          : yield* loadFullResult(row.omitting_json).pipe(
              Effect.mapError((cause) => new ScriptJournalError({ message: cause.message, cause }))
            )
      const parsed = yield* decodeJson(
        ProgressSchema,
        full === undefined ? row.data : JSON.stringify(full.data)
      ).pipe(Effect.option)
      if (Option.isNone(parsed)) continue
      const record = parsed.value
      const attempt = record.detached?.attempt ?? record.attempt ?? 1
      if (attempt < 1) continue
      const prev = attempts.get(attempt)?.data
      attempts.set(attempt, {
        attempt,
        data: {
          kind: "code_mode",
          phases: record.phases?.length ? record.phases : (prev?.["phases"] ?? []),
          phase_entries: record.phase_entries?.length
            ? record.phase_entries
            : (prev?.["phase_entries"] ?? []),
          agents: record.agents?.length ? record.agents : (prev?.["agents"] ?? []),
          tools: record.tools?.length ? record.tools : (prev?.["tools"] ?? [])
        }
      })
    }
    return [...attempts.values()].sort((a, b) => a.attempt - b.attempt)
  },
  Effect.mapError((cause) =>
    cause instanceof ScriptJournalError
      ? cause
      : new ScriptJournalError({ message: "Could not read script progress", cause })
  )
)

export const scriptProgressBackfill: Backfill = {
  name: "script_execution_progress",
  landed: "2026-11-09",
  chunk: Effect.fn("ScriptProgress.backfill")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{
      readonly script_ref: string
      readonly origin_run_id: string
      readonly origin_tool_call_id: string
    }>`SELECT script_ref, origin_run_id, origin_tool_call_id FROM code_mode_scripts
      WHERE script_ref > ${cursor ?? ""} AND progress_json IS NULL
      ORDER BY script_ref LIMIT ${Math.min(limit, 1)}`
    let converted = 0
    for (const row of rows) {
      const result = yield* readScriptExecutions(sql, {
        originRunId: row.origin_run_id,
        originToolCallId: row.origin_tool_call_id
      }).pipe(Effect.option)
      if (Option.isNone(result)) continue
      const value = Object.fromEntries(result.value.map((e) => [String(e.attempt), e.data]))
      yield* sql`UPDATE code_mode_scripts SET progress_json = ${JSON.stringify(value)}
        WHERE script_ref = ${row.script_ref} AND progress_json IS NULL`
      converted += 1
    }
    return { converted, next: rows.at(-1)?.script_ref }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM code_mode_scripts WHERE progress_json IS NULL`
    return row?.count ?? 0
  })
}

interface ScriptRow {
  readonly script_ref: string
  readonly origin_session_ref: string
  readonly origin_session_id: string
  readonly origin_run_id: string
  readonly origin_tool_call_id: string
  readonly profile_hash: string
  readonly saved_script_ref: string | null
  readonly status: string
  readonly version: number
  readonly attempt: number
  readonly auto_retries: number
  readonly error_json: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly ended_at: string | null
}

const StatusSchema = Schema.Literals([
  WORKFLOW_STATUS.running,
  WORKFLOW_STATUS.succeeded,
  WORKFLOW_STATUS.failed,
  WORKFLOW_STATUS.cancelled,
  WORKFLOW_STATUS.needs_attention
] as const)

const storeError = (
  reason: ScriptStoreError["reason"],
  message: string,
  ref?: string,
  cause?: unknown
): ScriptStoreError =>
  new ScriptStoreError({
    reason,
    message,
    ...(ref === undefined ? {} : { ref }),
    ...(cause === undefined ? {} : { cause })
  })

const storage = (message: string, ref?: string) => (cause: unknown) =>
  cause instanceof ScriptStoreError ? cause : storeError("storage", message, ref, cause)

const cancelledError: WorkflowError = {
  code: "cancelled",
  message: "The script was cancelled",
  retryable: false,
  recovery: NO_RECOVERY,
  preview: MESSAGE_PREVIEW
}

const selectScripts = (sql: SqlClient.SqlClient) => sql`
  SELECT script.script_ref, script.origin_session_ref, session.session_id AS origin_session_id,
         script.origin_run_id, script.origin_tool_call_id, script.profile_hash,
         script.saved_script_ref, script.status,
         script.version, script.attempt, script.auto_retries, script.error_json,
         script.created_at, script.updated_at, script.ended_at
  FROM code_mode_scripts AS script
  JOIN sessions AS session ON session.public_ref = script.origin_session_ref`

const decodeRecord = Effect.fn("ScriptStore.decode")(function* (row: ScriptRow) {
  const corrupt = (cause: unknown) =>
    storeError("corrupt", "Stored script record is corrupt", row.script_ref, cause)
  return {
    ref: row.script_ref,
    originSessionRef: row.origin_session_ref,
    originSessionId: row.origin_session_id,
    originRunId: row.origin_run_id,
    originToolCallId: row.origin_tool_call_id,
    profileHash: row.profile_hash,
    ...(row.saved_script_ref === null ? {} : { savedScriptRef: row.saved_script_ref }),
    status: yield* Schema.decodeUnknownEffect(StatusSchema)(row.status).pipe(
      Effect.mapError(corrupt)
    ),
    version: row.version,
    attempt: row.attempt,
    autoRetries: row.auto_retries,
    error:
      row.error_json === null
        ? null
        : yield* decodeJson(WorkflowErrorSchema, row.error_json).pipe(Effect.mapError(corrupt)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at
  } satisfies ScriptRecord
})

export const makeScriptStore = ({
  writer,
  sessionEvents
}: Pick<PersistenceDeps, "writer"> & {
  readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendBlockingWorkInTransaction">
}): ScriptStore["Service"] => {
  const sql = writer.sql
  const tx = <A, E>(msg: string, ref: string, body: Effect.Effect<A, E, UnitOfWork>) =>
    writer.transact(body).pipe(Effect.mapError(storage(msg, ref)))
  const load = Effect.fn("ScriptStore.load")(function* (ref: string) {
    const [row] = yield* sql<ScriptRow>`${selectScripts(sql)} WHERE script.script_ref = ${ref}`
    if (row === undefined) return yield* storeError("not_found", "Script does not exist", ref)
    return yield* decodeRecord(row)
  })
  const announce = (r: ScriptRecord) =>
    sessionEvents.appendBlockingWorkInTransaction(r.originSessionId)
  const originFenced = sql`EXISTS (SELECT 1 FROM chat_runs AS origin
    WHERE origin.run_id = script.origin_run_id
      AND ${runCancellationRequested(sql, sql`origin.metadata_json`)})`
  const runningWhere = (fenced: boolean) =>
    sql<ScriptRow>`${selectScripts(sql)}
      WHERE script.status = 'running' AND ${fenced ? originFenced : sql`NOT ${originFenced}`}
      ORDER BY script.created_at, script.script_ref`.pipe(
      Effect.mapError(storage("Could not read running scripts")),
      Effect.flatMap((rows) => Effect.forEach(rows, decodeRecord))
    )

  const settleIn = Effect.fn("ScriptStore.settleIn")(function* (
    ref: string,
    attempt: number,
    settlement: ScriptSettlement
  ) {
    const now = DateTime.formatIso(yield* DateTime.now)
    const errorJson = settlement.error === null ? null : JSON.stringify(settlement.error)
    const updated = yield* sql`UPDATE code_mode_scripts
      SET status = ${settlement.status}, error_json = ${errorJson}, version = version + 1,
          updated_at = ${now}, ended_at = ${now}
      WHERE script_ref = ${ref} AND status = 'running' AND attempt = ${attempt}
      RETURNING script_ref`
    if (updated.length === 0) return undefined
    const record = yield* load(ref)
    const payload: ScriptResultPayload = {
      kind: "script_result",
      sessionId: record.originSessionId,
      sessionRef: record.originSessionRef,
      originRunId: record.originRunId,
      workflowRef: ref,
      attempt,
      status: settlement.status,
      preview:
        settlement.error?.preview.kind === WORKFLOW_PREVIEW.line
          ? settlement.error.preview.text
          : null,
      sourceRefs: boundedSourceRefs(settlement.sourceRefs)
    }
    const body = scriptResultText({ value: settlement.value, error: settlement.error })
    yield* sql`INSERT INTO automation_deliveries (
        delivery_id, task_id, delivered_at, subject, body, payload, status, created_at, destinations
      ) VALUES (${scriptResultDeliveryId({ workflowRef: ref, attempt })}, NULL, NULL,
        'Script result', ${body}, ${JSON.stringify(payload)}, 'pending', ${now}, '[]')
      ON CONFLICT(delivery_id) DO NOTHING`
    yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.scriptResults)
    yield* announce(record)
    return record
  })

  return ScriptStore.of({
    get: (ref) => load(ref).pipe(Effect.mapError(storage("Could not read the script", ref))),
    running: () => runningWhere(false),
    runningOfFencedRuns: () => runningWhere(true),
    settle: (i) =>
      tx("Could not settle the script", i.ref, settleIn(i.ref, i.attempt, i.settlement)),
    create: (input) =>
      tx(
        "Could not create the script",
        input.ref,
        Effect.gen(function* () {
          const [prior] = yield* sql<ScriptRow>`${selectScripts(sql)}
            WHERE script.origin_run_id = ${input.originRunId}
              AND script.origin_tool_call_id = ${input.originToolCallId}`
          if (prior !== undefined) {
            if (prior.script_ref !== input.ref)
              return yield* storeError(
                "conflict",
                "This code_mode call already owns another script",
                input.ref
              )
            return yield* decodeRecord(prior)
          }
          const now = DateTime.formatIso(yield* DateTime.now)
          yield* sql`INSERT INTO code_mode_scripts (
              script_ref, origin_session_ref, origin_run_id, origin_tool_call_id, profile_hash,
              saved_script_ref, status, version, attempt, auto_retries, created_at, updated_at, progress_json
            ) VALUES (${input.ref}, ${input.originSessionRef}, ${input.originRunId},
              ${input.originToolCallId}, ${input.profileHash}, ${input.savedScriptRef ?? null},
              'running', 1, 1, 0, ${now}, ${now}, '{}')`
          const record = yield* load(input.ref)
          yield* announce(record)
          return record
        })
      ),
    nextAttempt: (input) =>
      tx(
        "Could not start the script's next attempt",
        input.ref,
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now)
          const updated = yield* sql`UPDATE code_mode_scripts
            SET attempt = attempt + 1, version = version + 1, updated_at = ${now},
                auto_retries = auto_retries + ${input.auto ? 1 : 0}
            WHERE script_ref = ${input.ref} AND status = 'running' AND attempt = ${input.attempt}
            RETURNING script_ref`
          if (updated.length === 0)
            return yield* storeError("conflict", "The script moved on before its retry", input.ref)
          return yield* load(input.ref)
        })
      ),
    retry: (input) =>
      tx(
        "Could not retry the script",
        input.ref,
        Effect.gen(function* () {
          const record = yield* load(input.ref)
          if (record.status === WORKFLOW_STATUS.running)
            return yield* storeError("conflict", "A running script cannot be retried", input.ref)
          if (record.version !== input.expectedVersion)
            return yield* storeError("conflict", "The script changed before the retry", input.ref)
          const now = DateTime.formatIso(yield* DateTime.now)
          yield* sql`UPDATE code_mode_scripts
            SET status = 'running', attempt = attempt + 1, version = version + 1,
                auto_retries = 0, error_json = NULL, updated_at = ${now}, ended_at = NULL
            WHERE script_ref = ${input.ref} AND version = ${input.expectedVersion}`
          const retried = yield* load(input.ref)
          yield* announce(retried)
          return retried
        })
      ),
    cancel: (ref) =>
      tx(
        "Could not cancel the script",
        ref,
        Effect.gen(function* () {
          const record = yield* load(ref)
          if (record.status !== WORKFLOW_STATUS.running) return record
          yield* settleUnstartedToolWorkForTerminalInTransaction(
            sql,
            record.originRunId,
            DateTime.formatIso(yield* DateTime.now),
            "cancelled",
            { scriptToolCallId: record.originToolCallId }
          )
          const cancelled = yield* settleIn(ref, record.attempt, {
            status: "cancelled",
            value: null,
            error: cancelledError,
            sourceRefs: []
          })
          return cancelled ?? (yield* load(ref))
        })
      ),
    progress: (input) =>
      tx(
        "Could not save script progress",
        input.ref,
        Effect.gen(function* () {
          const record = yield* load(input.ref)
          if (record.attempt !== input.attempt) return
          const prior = yield* readScriptExecutions(sql, record)
          const snapshots = Object.fromEntries(prior.map((e) => [String(e.attempt), e.data]))
          const previous = snapshots[String(input.attempt)]
          const data = { ...input.data }
          for (const field of ["phases", "phase_entries", "agents", "tools"]) {
            const value = data[field]
            const priorValue = previous?.[field]
            if (
              Array.isArray(value) &&
              value.length === 0 &&
              Schema.is(Schema.Array(Schema.Json))(priorValue)
            )
              data[field] = priorValue
          }
          snapshots[String(input.attempt)] = data
          yield* sql`UPDATE code_mode_scripts SET progress_json = ${JSON.stringify(snapshots)}
            WHERE script_ref = ${input.ref} AND attempt = ${input.attempt}`
        })
      )
  })
}
