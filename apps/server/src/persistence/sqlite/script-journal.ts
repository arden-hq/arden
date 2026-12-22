import type { RuntimeRunStatus, TranscriptCodeModeDeliverable } from "@arden-hq/protocol/chat"
import { TranscriptCodeModeDeliverableSchema } from "@arden-hq/protocol/effect/chat"
import { isActiveRunStatus, RUN_STATUS } from "@arden-hq/protocol/runs"
import {
  AGENT_RUN,
  WORKFLOW_EFFECT,
  WORKFLOW_STATUS,
  type WorkflowEffectDisposition,
  type WorkflowSourceRef
} from "@arden-hq/protocol/workflows"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { Effect, Option, Predicate, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqlClient, type SqlError } from "effect/unstable/sql"
import { WorkflowSourceRefSchema } from "@arden-hq/protocol/effect/workflows"
import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"

import type { PersistenceDeps } from "./deps.js"
import type { ToolCallPlan } from "../work/task-direction.js"
import type { ToolExecutionStore, ToolExecutionStoreError } from "../tools/store.js"
import {
  AGENT_REUSE,
  agentReuseDecision,
  CALL_CHANGE,
  type CallChange,
  callEffect,
  latestNestedRuns,
  mergeEffectDisposition,
  NESTED_RETRY,
  type NestedCall,
  nestedRerunId,
  nestedRetryDecision,
  type NestedRun,
  nestedRuns,
  nextLaunch,
  readScriptExecutions,
  retryVerdict,
  type ScriptChild,
  type ScriptChildId
} from "./script-store.js"
import { activeRunStatusList, TOOL_STATUS } from "./status-sets.js"
import { addSourceRefs, boundedSourceRefs } from "../workflows/source-refs.js"
import { callChange } from "./run-authority.js"
import { decodeJson } from "./json.js"
import {
  descendantCalls,
  detachedOwnedCalls,
  requireLiveWorkflowOwner,
  scriptAgentRuns,
  scriptHandoffs
} from "./run-cause.js"
import { MAX_SCRIPT_RESULT_ATTEMPTS } from "../scripts/results.js"
import { mapToolError, preserveToolError, type ValidToolExecutionIdentity } from "./tool-rows.js"
import { readManagedObjectDescriptor } from "../managed-output/descriptor.js"
import { readNestedCallFacts, withCallFacts } from "./mutation-links.js"
import { runDescendants, sessionDescendants } from "./tree-walk.js"
import { runHoldsWorkSql } from "./run-liveness.js"
import {
  type ScriptAgentView,
  type ScriptChildRun,
  ScriptJournal,
  ScriptJournalError,
  type ScriptOrigin
} from "../scripts/journal.js"
import { type CallParent, NESTING, type NestingKind, SCRIPT_NESTINGS } from "../tools/tool-roles.js"

interface CallLineage {
  readonly parent: CallParent | undefined
  readonly script: string | undefined
}

export const beginLineage = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  identity: ValidToolExecutionIdentity,
  plan: ToolCallPlan | undefined
) {
  const parent = plan !== undefined && "nesting" in plan ? plan : undefined
  let script: string | undefined
  if (parent !== undefined) {
    const [row] = yield* sql<{ readonly script_tool_call_id: string | null }>`
      SELECT script_tool_call_id FROM tool_calls
      WHERE run_id = ${identity.runId} AND tool_call_id = ${parent.toolCallId}`.pipe(
      Effect.mapError(preserveToolError("begin", identity))
    )
    script =
      row?.script_tool_call_id ??
      (SCRIPT_NESTINGS.includes(parent.nesting.kind) ? parent.toolCallId : undefined)
  }
  const lineage: CallLineage = { parent, script }
  yield* requireLiveWorkflowOwner(sql, identity, "begin", lineage)
  return lineage
})

export const detachedLineage = (
  sql: SqlClient.SqlClient,
  identity: ValidToolExecutionIdentity,
  lineage: CallLineage
): Effect.Effect<ReadonlySet<string>, ToolExecutionStoreError> =>
  detachedOwnedCalls(
    sql,
    identity.runId,
    new Map(lineage.script === undefined ? [] : [[identity.toolCallId, lineage.script] as const])
  ).pipe(
    Effect.mapError(
      mapToolError("begin", "storage", "Could not verify the detached workflow owner", identity)
    )
  )

export const approvedFollowUpOf = (lineage: CallLineage): string | undefined =>
  lineage.parent?.nesting.kind === NESTING.approved ? lineage.parent.toolCallId : undefined

export const lineageColumns = (
  lineage: CallLineage
): readonly [string | null, NestingKind | null, string | null] => [
  lineage.parent?.toolCallId ?? null,
  lineage.parent?.nesting.kind ?? null,
  lineage.script ?? null
]

export const recordAgentCall = (
  sql: SqlClient.SqlClient,
  call: { readonly runId: string; readonly toolCallId: string },
  lineage: CallLineage
): Effect.Effect<unknown, SqlError.SqlError> => {
  const nesting = lineage.parent?.nesting
  return nesting?.kind === NESTING.workflow
    ? sql`INSERT OR IGNORE INTO script_agent_calls (run_id, tool_call_id, agent_key, launch)
        VALUES (${call.runId}, ${call.toolCallId}, ${nesting.agentKey}, ${nesting.launch})`
    : Effect.void
}

const scriptAgentsFromSql = (sql: SqlClient.SqlClient, origin: ScriptOrigin) =>
  sql`${scriptAgentRuns(sql)}
    WHERE child.parent_run_id = ${origin.originRunId} AND child.session_type = 'agent'
      AND spawn.parent_tool_call_id = ${origin.originToolCallId}
    ORDER BY child.started_at, child.session_id`

export const makeToolDescends =
  ({ reader }: Pick<PersistenceDeps, "reader">): ToolExecutionStore["Service"]["descends"] =>
  (call, ancestor) =>
    call.toolCallId === ancestor
      ? Effect.succeed(true)
      : reader<{ readonly present: number }>`SELECT 1 AS present
          WHERE ${call.toolCallId} IN ${descendantCalls(reader, call.runId, ancestor)}`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.mapError(
            mapToolError("history", "storage", "Could not read the call's parents", call)
          )
        )

const decodeSourceRef = Schema.decodeUnknownOption(WorkflowSourceRefSchema)

const sourceRefsFromResult = Effect.fn("ScriptJournal.sourceRefs")(function* (
  resultJson: string | null
) {
  if (resultJson === null) return []
  const result = yield* decodeJson(Schema.Json, resultJson).pipe(Effect.option)
  const host =
    Option.isSome(result) && Predicate.isObject(result.value) ? result.value["host"] : undefined
  if (!Predicate.isObject(host)) return []
  const refs: Array<WorkflowSourceRef> = []
  if (Array.isArray(host["source_refs"])) {
    for (const item of host["source_refs"]) {
      const decoded = decodeSourceRef(item)
      if (Option.isSome(decoded)) refs.push(decoded.value)
    }
  }
  const desc = readManagedObjectDescriptor(host["managed_output"])
  if (desc !== undefined && !refs.some((s) => s.ref === desc.ref)) {
    refs.push({
      ...desc,
      provider: "arden",
      kind: "managed_output",
      ref: desc.ref,
      title: "Localized tool output"
    })
  }
  return boundedSourceRefs(refs)
})

const observeChildRunEffects = Effect.fn("ScriptJournal.observeChild")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [root] = yield* sql<{ readonly session_id: string }>`
    SELECT run.session_id FROM chat_runs AS run WHERE run.run_id = ${runId} LIMIT 1`
  if (root === undefined) return { effectDisposition: "unknown" as const, sourceRefs: [] }
  const owned = sql`(SELECT run_id FROM handoffs)`
  const subtree = sql`${scriptHandoffs(sql, sql`SELECT ${runId} AS run_id`)}, ${sessionDescendants(
    sql,
    {
      name: "subtree",
      from: sql`SELECT ${root.session_id} AS session_id`,
      where: sql`walk.depth > 0 OR child.parent_run_id IN ${owned}`,
      depth: { max: 64 }
    }
  )}`
  const rows = yield* sql<{ readonly change: CallChange; readonly result_json: string | null }>`
    WITH RECURSIVE ${subtree}
    SELECT ${callChange(sql)} AS change, call.result_json FROM tool_calls AS call
    JOIN subtree ON subtree.session_id = call.session_id
    WHERE call.tool_name <> 'spawn_agent' AND (subtree.depth > 0 OR call.run_id IN ${owned})
    ORDER BY call.started_at, call.run_id, call.tool_call_id`
  let observed: WorkflowEffectDisposition = "none"
  const sourceRefs = new Map<string, WorkflowSourceRef>()
  for (const row of rows) {
    observed = mergeEffectDisposition(observed, callEffect(row.change))
    addSourceRefs(sourceRefs, yield* sourceRefsFromResult(row.result_json))
  }
  const open = yield* sql<{ readonly run_id: string }>`
    WITH RECURSIVE ${subtree}
    SELECT run.run_id FROM chat_runs AS run JOIN subtree ON subtree.session_id = run.session_id
    WHERE run.status IN ${activeRunStatusList} AND (subtree.depth > 0 OR run.run_id IN ${owned})
    UNION ALL
    SELECT json_extract(session.metadata, '$.agent_trace_retained_run_id')
    FROM sessions AS session JOIN subtree ON subtree.session_id = session.session_id
    WHERE json_type(session.metadata, '$.agent_trace_retained_run_id') = 'text'
      AND (subtree.depth > 0 OR json_extract(session.metadata, '$.agent_trace_retained_run_id') IN ${owned})
    LIMIT 1`
  if (open[0] !== undefined) observed = mergeEffectDisposition(observed, "unknown")
  return { effectDisposition: observed, sourceRefs: [...sourceRefs.values()] }
})

type JournalCall = NestedCall &
  NestedRun & { readonly toolCallId: string; readonly rejected: boolean }

const journalError = (message: string) => (cause: unknown) =>
  cause instanceof ScriptJournalError ? cause : new ScriptJournalError({ message, cause })

const isNestedStatus = Schema.is(
  Schema.Literals(["running", "ready", "completed", "paused", "uncertain"] as const)
)

const outputCheck = (schema: Readonly<Record<string, Schema.Json>> | undefined) => {
  if (schema === undefined) return (text: string) => ({ valid: true as const, value: text })
  const validate = new AjvJsonSchemaValidator().getValidator<Schema.Json>(schema)
  return (text: string) => {
    const parsed = parseJsonTextOrUndefined(text)
    if (parsed === undefined) return { valid: false as const }
    const checked = validate(parsed)
    return checked.valid ? { valid: true as const, value: checked.data } : { valid: false as const }
  }
}

const readChildResult = Effect.fn("ScriptJournal.childResult")(function* (
  sql: SqlClient.SqlClient,
  runId: string | null
): Effect.fn.Return<ScriptChildRun, SqlError.SqlError> {
  if (runId === null) return { status: "missing" }
  const rows = yield* sql<{
    readonly status: RuntimeRunStatus | null
    readonly error: string | null
    readonly text: string | null
    readonly pending: number
  }>`WITH RECURSIVE ${scriptHandoffs(sql, sql`SELECT ${runId} AS run_id`)}
      SELECT CASE WHEN script.status = ${WORKFLOW_STATUS.cancelled} THEN ${RUN_STATUS.cancelled}
                  ELSE run.status END AS status, COALESCE(run.error_message, run.stop_reason) AS error,
        CASE WHEN script.status = ${WORKFLOW_STATUS.running} THEN 1
        WHEN handoffs.awaiting_receipt THEN EXISTS (
          SELECT 1 FROM automation_deliveries AS delivery
          WHERE json_extract(delivery.payload, '$.sessionId') = (
            SELECT +session_id FROM sessions WHERE public_ref = script.origin_session_ref)
            AND json_extract(delivery.payload, '$.kind') = 'script_result'
            AND json_extract(delivery.payload, '$.workflowRef') = script.script_ref
            AND json_extract(delivery.payload, '$.attempt') = script.attempt
            AND delivery.status = 'pending' AND delivery.attempt_count < ${MAX_SCRIPT_RESULT_ATTEMPTS}
        ) ELSE 0 END AS pending,
        COALESCE(json_extract(run.metadata_json, '$.terminal_result.text'),
          CASE WHEN json_type(message.message_json, '$.content') = 'text'
               THEN json_extract(message.message_json, '$.content') END) AS text
      FROM handoffs
      LEFT JOIN code_mode_scripts AS script ON script.script_ref = handoffs.script_ref
      LEFT JOIN chat_runs AS run ON run.run_id = handoffs.run_id
      LEFT JOIN session_turns AS turn ON turn.session_id = run.session_id
        AND turn.turn_id = json_extract(run.metadata_json, '$.turn_id')
      LEFT JOIN session_messages AS message ON message.session_id = run.session_id
        AND message.message_id = COALESCE(run.completion_message_id, turn.message_end_id)
        AND message.role = ${ROLE.assistant}
      ORDER BY handoffs.script_ref IS NOT NULL, run.started_at, turn.turn_index, run.rowid`
  if (rows.some((row) => row.status === RUN_STATUS.cancelled)) return { status: "cancelled" }
  if (rows.some((row) => row.pending || (row.status !== null && isActiveRunStatus(row.status))))
    return { status: "active" }
  const last = rows.at(-1)
  if (!last || rows[0]?.status === null) return { status: "missing" }
  if (rows.some((row) => row.status === null))
    return { status: "failed", message: "The child workflow result could not be delivered" }
  if (last.status === RUN_STATUS.completed)
    return { status: "completed", text: last.text ?? undefined }
  if (last.status === RUN_STATUS.interrupted)
    return { status: "interrupted", message: last.error ?? undefined }
  return { status: "failed", message: last.error ?? undefined }
})

const readScriptChildren = Effect.fn("ScriptJournal.children")(
  function* (
    sql: SqlClient.SqlClient,
    origin: ScriptOrigin,
    include: (id: ScriptChildId) => boolean = () => true
  ) {
    const rows = yield* sql<{
      readonly parent_tool_call_id: string
      readonly session_id: string
      readonly agent_key: string
      readonly launch: number | null
      readonly run_id: string | null
    }>`SELECT child.parent_tool_call_id, child.session_id, agent.agent_key, agent.launch, run.run_id
      ${scriptAgentsFromSql(sql, origin)}`
    const matched = rows.flatMap((row) => {
      const id = { key: row.agent_key, launch: row.launch ?? undefined }
      return include(id) ? [{ row, id }] : []
    })
    return yield* Effect.forEach(
      matched,
      Effect.fn("ScriptJournal.child")(function* ({ row, id }) {
        const observed =
          row.run_id === null
            ? { effectDisposition: "unknown" as const, sourceRefs: [] }
            : yield* observeChildRunEffects(sql, row.run_id)
        const run = yield* readChildResult(sql, row.run_id)
        return {
          toolCallId: row.parent_tool_call_id,
          id,
          run,
          effect:
            run.status === "active"
              ? mergeEffectDisposition(observed.effectDisposition, "unknown")
              : observed.effectDisposition,
          sourceRefs: observed.sourceRefs,
          childSessionId: row.session_id,
          childRunId: row.run_id ?? undefined
        } satisfies ScriptChild & {
          readonly childSessionId: string
          readonly childRunId: string | undefined
        }
      })
    )
  },
  Effect.mapError(journalError("Could not read the script's agents"))
)

const readNestedCalls = Effect.fn("ScriptJournal.nested")(
  function* (
    sql: SqlClient.SqlClient,
    origin: ScriptOrigin,
    step?: { readonly base: string; readonly attempt: number }
  ) {
    const scripts = yield* sql<{ readonly attempt: number }>`
      SELECT attempt FROM code_mode_scripts
      WHERE origin_run_id = ${origin.originRunId} AND origin_tool_call_id = ${origin.originToolCallId}`
    const attempts = Math.max(step?.attempt ?? 1, ...scripts.map((s) => s.attempt))
    const scope =
      step === undefined
        ? descendantCalls(sql, origin.originRunId, origin.originToolCallId, NESTING.code)
        : sql.in([
            step.base,
            ...Array.from({ length: attempts }, (_, i) => nestedRerunId(step.base, i + 1))
          ])
    const rows = yield* sql<{
      readonly tool_call_id: string
      readonly status: string
      readonly is_error: number | null
      readonly rejected: number
      readonly change: CallChange
    }>`SELECT call.tool_call_id, call.status,
         json_extract(call.result_json, '$.is_error') AS is_error,
         EXISTS (SELECT 1 FROM pending_approvals AS decision
           WHERE decision.run_id = call.run_id AND decision.tool_call_id = call.tool_call_id
             AND decision.delivery_mode = 'pause' AND decision.status = 'rejected') AS rejected,
         ${callChange(sql)} AS change
      FROM tool_calls AS call
      WHERE call.run_id = ${origin.originRunId} AND call.tool_call_id IN ${scope}`
    const calls = rows.flatMap((r) =>
      isNestedStatus(r.status)
        ? [
            {
              toolCallId: r.tool_call_id,
              status: r.status,
              isError: r.is_error === 1,
              rejected: r.rejected === 1,
              change: r.change
            }
          ]
        : []
    )
    return nestedRuns(calls, attempts).filter(
      (call): call is JournalCall => step === undefined || call.base === step.base
    )
  },
  Effect.mapError(journalError("Could not read the script's nested calls"))
)

interface AgentRowFields {
  readonly parent_tool_call_id: string
  readonly agent_key: string
  readonly public_ref: string
  readonly name: string | null
  readonly mode: string | null
}

type AgentRow =
  | (AgentRowFields & { readonly run_id: null; readonly run_status: null })
  | (AgentRowFields & { readonly run_id: string; readonly run_status: RuntimeRunStatus })

const AGENT_MODES = ["research", "code", "work"] as const
const DefinitionSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  script: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  max_agents: Schema.optionalKey(Schema.Int)
})

export const makeScriptJournal = ({
  reader
}: Pick<PersistenceDeps, "reader">): ScriptJournal["Service"] =>
  ScriptJournal.of({
    agentDecision: Effect.fn("ScriptJournal.agentDecision")(function* (input) {
      const children = yield* readScriptChildren(reader, input, (id) => id.key === input.key)
      const decided = agentReuseDecision(children, outputCheck(input.schema))
      if (decided.kind === AGENT_REUSE.launch)
        return { kind: "launch" as const, launch: nextLaunch(children) }
      if (decided.kind === AGENT_REUSE.refuse) return decided
      const matchedChild = children.find((c) => c.toolCallId === decided.toolCallId)
      return {
        ...decided,
        sourceRefs: matchedChild?.sourceRefs ?? [],
        ...(matchedChild === undefined
          ? {}
          : { childSessionId: matchedChild.childSessionId, childRunId: matchedChild.childRunId })
      }
    }),
    nestedCall: Effect.fn("ScriptJournal.nestedCall")(function* (input) {
      const latest = latestNestedRuns(
        yield* readNestedCalls(reader, input, { base: input.toolCallId, attempt: input.attempt })
      )[0]
      if (latest?.rejected) return { kind: "run" as const, toolCallId: latest.toolCallId }
      if (input.replayFailure && (latest?.status !== TOOL_STATUS.completed || !latest.isError))
        return yield* new ScriptJournalError({
          message: "Arden could not verify the earlier tool failure"
        })
      if (latest === undefined) return { kind: "run" as const, toolCallId: input.toolCallId }
      const decision = nestedRetryDecision(latest)
      if (decision === NESTED_RETRY.refuse)
        return {
          kind: "refuse" as const,
          toolCallId: latest.toolCallId,
          effect:
            latest.change === CALL_CHANGE.applied
              ? WORKFLOW_EFFECT.applied
              : WORKFLOW_EFFECT.unknown
        }
      const retry =
        decision === NESTED_RETRY.rerun &&
        !input.replayFailure &&
        latest.status !== TOOL_STATUS.ready
      return {
        kind: "run" as const,
        toolCallId: retry ? nestedRerunId(input.toolCallId, input.attempt) : latest.toolCallId
      }
    }),
    retryVerdict: Effect.fn("ScriptJournal.retryVerdict")(function* (origin, mode) {
      return retryVerdict({
        mode,
        children: yield* readScriptChildren(reader, origin),
        nested: yield* readNestedCalls(reader, origin)
      })
    }),
    awaitingDecision: (origin) =>
      reader<{ readonly present: number }>`SELECT 1 AS present FROM pending_approvals
        WHERE run_id = ${origin.originRunId} AND delivery_mode = 'pause' AND status = 'pending'
          AND tool_call_id IN ${descendantCalls(reader, origin.originRunId, origin.originToolCallId)}
        LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(journalError("Could not read the script's pending decisions"))
      ),
    childDeliverables: Effect.fn("ScriptJournal.childDeliverables")(
      function* (runId) {
        const rows = yield* reader<{ readonly items: string }>`WITH RECURSIVE
          ${scriptHandoffs(reader, reader`SELECT ${runId} AS run_id`)}
          SELECT json_extract(m.message_json, '$.code_mode_deliverables') AS items
          FROM chat_runs AS run
          JOIN session_turns AS t ON t.session_id = run.session_id
            AND t.turn_id = json_extract(run.metadata_json, '$.turn_id')
          JOIN session_messages AS m ON m.session_id = t.session_id
            AND m.seq BETWEEN t.message_start_seq AND t.message_end_seq
          WHERE run.run_id IN (SELECT run_id FROM handoffs)
            AND m.role = ${ROLE.tool} AND json_extract(m.message_json, '$.turn_id') = t.turn_id
            AND json_type(m.message_json, '$.code_mode_deliverables') = 'array'
          ORDER BY m.seq`
        const declared = new Map<string, TranscriptCodeModeDeliverable>()
        const valid = Schema.is(TranscriptCodeModeDeliverableSchema)
        for (const row of rows) {
          const items = parseJsonTextOrUndefined(row.items)
          if (Array.isArray(items))
            for (const item of items) if (valid(item) && item.ref) declared.set(item.ref, item)
        }
        return [...declared.values()]
      },
      Effect.mapError(journalError("Could not read the child workflow's outputs"))
    ),
    childResult: (runId) =>
      readChildResult(reader, runId).pipe(
        Effect.mapError(journalError("Could not read the child workflow result"))
      ),
    observeChild: (runId) =>
      observeChildRunEffects(reader, runId).pipe(
        Effect.mapError(journalError("Could not read what a script agent changed"))
      ),
    activeChildRuns: (target) => {
      const first =
        "runId" in target
          ? reader`SELECT ${target.runId} AS run_id`
          : reader`SELECT run.run_id ${scriptAgentsFromSql(reader, target)}`
      return reader<{ readonly run_id: string }>`
        WITH RECURSIVE ${scriptHandoffs(reader, first)},
        ${runDescendants(reader, {
          name: "subtree",
          from: reader`SELECT run_id FROM handoffs`
        })}
        SELECT run.run_id FROM subtree
        CROSS JOIN chat_runs AS run ON run.run_id = subtree.run_id
        WHERE ${runHoldsWorkSql(reader, "run")} ORDER BY run.started_at, run.run_id`.pipe(
        Effect.map((rows) => rows.map((r) => r.run_id)),
        Effect.mapError(journalError("Could not read the script's running agents"))
      )
    },
    agents: Effect.fn("ScriptJournal.agents")(
      function* (origin) {
        const rows = yield* reader<AgentRow>`
          SELECT child.parent_tool_call_id, agent.agent_key, child.public_ref, child.name,
                 json_extract(child.metadata, '$.agent.mode') AS mode, run.status AS run_status, run.run_id
          ${scriptAgentsFromSql(reader, origin)}`
        const byKey = new Map<string, ScriptAgentView>()
        for (const row of rows) {
          const { status } = yield* readChildResult(reader, row.run_id)
          let viewStatus: ScriptAgentView["status"] = "failed"
          if (status === "active") viewStatus = "running"
          else if (status === "completed") viewStatus = "completed"
          byKey.set(row.agent_key, {
            key: row.agent_key,
            attempts: [
              ...(byKey.get(row.agent_key)?.attempts ?? []),
              {
                session_ref: row.public_ref,
                tool_call_id: row.parent_tool_call_id,
                run:
                  row.run_id === null
                    ? { kind: AGENT_RUN.none }
                    : { kind: AGENT_RUN.run, run_id: row.run_id, status: row.run_status }
              }
            ],
            label: row.name ?? "Agent",
            mode: AGENT_MODES.find((m) => m === row.mode) ?? "unrecorded",
            status: viewStatus,
            sessionRef: row.public_ref
          })
        }
        return [...byKey.values()]
      },
      Effect.mapError(journalError("Could not read the script's agents"))
    ),
    definition: Effect.fn("ScriptJournal.definition")(
      function* (origin) {
        const [row] = yield* reader<{
          readonly arguments_json: string
          readonly started_at: string | null
        }>`
          SELECT arguments_json, started_at FROM tool_calls
          WHERE run_id = ${origin.originRunId} AND tool_call_id = ${origin.originToolCallId}`
        if (row === undefined) return undefined
        const decoded = yield* decodeJson(DefinitionSchema, row.arguments_json).pipe(Effect.option)
        if (Option.isNone(decoded)) return undefined
        const { code, script, args, max_agents } = decoded.value
        if (code === undefined && script === undefined) return undefined
        const parsedStartedAt = row.started_at === null ? Number.NaN : Date.parse(row.started_at)
        return {
          ...(code === undefined ? {} : { code }),
          ...(script === undefined ? {} : { script }),
          args: args ?? {},
          ...(max_agents === undefined ? {} : { maxAgents: max_agents }),
          ...(Number.isFinite(parsedStartedAt) ? { startedAtMs: parsedStartedAt } : {})
        }
      },
      Effect.mapError(journalError("Could not read the script's code"))
    ),
    executions: (origin) =>
      readScriptExecutions(reader, origin).pipe(
        Effect.flatMap((saved) =>
          readNestedCallFacts(reader, {
            runId: origin.originRunId,
            toolCallId: origin.originToolCallId
          }).pipe(
            Effect.map((calls) =>
              saved.map((ex) => ({ ...ex, data: withCallFacts(calls, ex.data) }))
            ),
            Effect.mapError(journalError("Could not read what a script's calls did"))
          )
        )
      )
  })
