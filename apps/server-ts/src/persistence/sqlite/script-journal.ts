import type { RuntimeRunStatus } from "@arden-hq/protocol/chat"
import {
  AGENT_RUN,
  WORKFLOW_EFFECT,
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
  SCRIPT_CHILD_RUN,
  type ScriptChild,
  type ScriptChildId,
  scriptChildRun
} from "./script-store.js"
import { activeRunStatusList, TOOL_STATUS } from "./status-sets.js"
import { addSourceRefs, boundedSourceRefs } from "../workflows/source-refs.js"
import { callChange } from "./run-authority.js"
import { decodeJson } from "./json.js"
import { descendantCalls, detachedOwnedCalls, requireLiveWorkflowOwner } from "./run-cause.js"
import { preserveToolError, toolError, type ValidToolExecutionIdentity } from "./tool-rows.js"
import { readManagedObjectDescriptor } from "../managed-output/descriptor.js"
import { readNestedCallFacts, withCallFacts } from "./mutation-links.js"
import { sessionDescendants } from "./tree-walk.js"
import {
  type ScriptAgentView,
  ScriptJournal,
  ScriptJournalError,
  type ScriptOrigin
} from "../scripts/journal.js"
import { type CallParent, NESTING, type NestingKind, SCRIPT_NESTINGS } from "../tools/tool-roles.js"

interface CallLineage {
  readonly parent: CallParent | undefined
  readonly script: string | undefined
}

const plannedParent = (plan: ToolCallPlan | undefined) =>
  plan === undefined || !("nesting" in plan) ? undefined : plan

const callLineage = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  parent: CallParent | undefined
) {
  if (parent === undefined) return { parent, script: undefined } satisfies CallLineage
  const rows = yield* sql<{ readonly script_tool_call_id: string | null }>`
    SELECT script_tool_call_id FROM tool_calls
    WHERE run_id = ${runId} AND tool_call_id = ${parent.toolCallId}`
  const inherited = rows[0]?.script_tool_call_id ?? undefined
  const script =
    inherited ?? (SCRIPT_NESTINGS.includes(parent.nesting.kind) ? parent.toolCallId : undefined)
  return { parent, script } satisfies CallLineage
})

export const beginLineage = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  identity: ValidToolExecutionIdentity,
  plan: ToolCallPlan | undefined
) {
  const lineage = yield* callLineage(sql, identity.runId, plannedParent(plan)).pipe(
    Effect.mapError(preserveToolError("begin", identity))
  )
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
    Effect.mapError((cause) =>
      toolError("begin", "storage", "Could not verify the detached workflow owner", identity, cause)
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

const scriptAgentJoin = (sql: SqlClient.SqlClient, origin: string) =>
  sql`JOIN tool_calls AS spawn ON spawn.run_id = child.parent_run_id
      AND spawn.tool_call_id = child.parent_tool_call_id
      AND spawn.parent_tool_call_id = ${origin} AND spawn.nesting = ${NESTING.workflow}
    JOIN script_agent_calls AS agent ON agent.run_id = spawn.run_id
      AND agent.tool_call_id = spawn.tool_call_id`

export const makeToolDescends =
  ({ reader }: Pick<PersistenceDeps, "reader">): ToolExecutionStore["Service"]["descends"] =>
  (call, ancestor) =>
    call.toolCallId === ancestor
      ? Effect.succeed(true)
      : reader<{ readonly present: number }>`SELECT 1 AS present
          WHERE ${call.toolCallId} IN ${descendantCalls(reader, call.runId, ancestor)}`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.mapError((cause) =>
            toolError("history", "storage", "Could not read the call's parents", call, cause)
          )
        )

interface ObservedToolCallRow {
  readonly change: CallChange
  readonly result_json: string | null
}

const decodeSourceRef = Schema.decodeUnknownOption(WorkflowSourceRefSchema)

const sourceRefsFromResult = Effect.fn("ScriptJournal.sourceRefs")(function* (
  resultJson: string | null
) {
  if (resultJson === null) return []
  const result = yield* decodeJson(Schema.Json, resultJson).pipe(Effect.option)
  if (Option.isNone(result)) return []
  const host = Predicate.isObject(result.value) ? result.value["host"] : undefined
  if (!Predicate.isObject(host)) return []
  const sourceRefs: Array<WorkflowSourceRef> = []
  const candidates = host["source_refs"]
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      const decoded = decodeSourceRef(candidate)
      if (Option.isSome(decoded)) sourceRefs.push(decoded.value)
    }
  }
  const descriptor = readManagedObjectDescriptor(host["managed_output"])
  if (descriptor !== undefined && !sourceRefs.some((source) => source.ref === descriptor.ref)) {
    sourceRefs.push({
      ...descriptor,
      provider: "arden",
      kind: "managed_output",
      ref: descriptor.ref,
      title: "Localized tool output"
    })
  }
  return boundedSourceRefs(sourceRefs)
})

const observeChildRunEffects = Effect.fn("ScriptJournal.observeChild")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const roots = yield* sql<{ readonly session_id: string }>`
    SELECT run.session_id FROM chat_runs AS run WHERE run.run_id = ${runId} LIMIT 1
  `
  const root = roots[0]
  if (root === undefined) return { effectDisposition: "unknown" as const, sourceRefs: [] }
  const subtree = sessionDescendants(sql, {
    name: "subtree",
    from: sql`SELECT ${root.session_id} AS session_id`,
    where: sql`walk.depth > 0 OR child.parent_run_id = ${runId}`,
    depth: { max: 64 }
  })
  const rows = yield* sql<ObservedToolCallRow>`
    WITH RECURSIVE ${subtree}
    SELECT ${callChange(sql)} AS change, call.result_json
    FROM tool_calls AS call
    JOIN subtree ON subtree.session_id = call.session_id
    WHERE call.tool_name <> 'spawn_agent'
      AND (subtree.depth > 0 OR call.run_id = ${runId})
    ORDER BY call.started_at, call.run_id, call.tool_call_id
  `
  let observed: WorkflowEffectDisposition = "none"
  const sourceRefs = new Map<string, WorkflowSourceRef>()
  for (const row of rows) {
    observed = mergeEffectDisposition(observed, callEffect(row.change))
    addSourceRefs(sourceRefs, yield* sourceRefsFromResult(row.result_json))
  }
  const open = yield* sql<{ readonly run_id: string }>`
    WITH RECURSIVE ${subtree}
    SELECT run.run_id FROM chat_runs AS run
    JOIN subtree ON subtree.session_id = run.session_id
    WHERE run.status IN ${activeRunStatusList}
      AND (subtree.depth > 0 OR run.run_id = ${runId})
    UNION ALL
    SELECT json_extract(session.metadata, '$.agent_trace_retained_run_id')
    FROM sessions AS session
    JOIN subtree ON subtree.session_id = session.session_id
    WHERE json_type(session.metadata, '$.agent_trace_retained_run_id') = 'text'
      AND (subtree.depth > 0
        OR json_extract(session.metadata, '$.agent_trace_retained_run_id') = ${runId})
    LIMIT 1
  `
  if (open[0] !== undefined) observed = mergeEffectDisposition(observed, "unknown")
  return { effectDisposition: observed, sourceRefs: [...sourceRefs.values()] }
})

const activeScriptChildRuns = Effect.fn("ScriptJournal.activeChildRuns")(function* (
  sql: SqlClient.SqlClient,
  origin: { readonly originRunId: string; readonly originToolCallId: string }
) {
  const rows = yield* sql<{ readonly run_id: string }>`
    WITH RECURSIVE ${sessionDescendants(sql, {
      name: "subtree",
      from: sql`SELECT child.session_id FROM sessions AS child
        ${scriptAgentJoin(sql, origin.originToolCallId)}
        WHERE child.parent_run_id = ${origin.originRunId}`
    })}
    SELECT DISTINCT run.run_id FROM chat_runs AS run
    JOIN subtree ON subtree.session_id = run.session_id
    WHERE run.status IN ${activeRunStatusList}
    ORDER BY run.started_at, run.run_id
  `
  return rows.map((row) => row.run_id)
})

interface ChildRow {
  readonly parent_tool_call_id: string
  readonly agent_key: string
  readonly launch: number | null
  readonly run_id: string | null
  readonly run_status: string | null
  readonly content: string | null
}

interface NestedRow {
  readonly tool_call_id: string
  readonly status: string
  readonly is_error: number | null
  readonly rejected: number
  readonly change: CallChange
}

type JournalCall = NestedCall &
  NestedRun & { readonly toolCallId: string; readonly rejected: boolean }

const journalError = (message: string) => (cause: unknown) =>
  new ScriptJournalError({ message, cause })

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

const readScriptChildren = Effect.fn("ScriptJournal.children")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptOrigin,
  include: (id: ScriptChildId) => boolean = () => true
) {
  const rows = yield* sql<ChildRow>`
    SELECT child.parent_tool_call_id, agent.agent_key, agent.launch, run.run_id,
      run.status AS run_status,
      (SELECT CASE WHEN json_type(message.message_json, '$.content') = 'text'
                   THEN json_extract(message.message_json, '$.content') END
       FROM session_messages AS message
       WHERE message.session_id = child.session_id AND message.role = ${ROLE.assistant}
       ORDER BY message.seq DESC
       LIMIT 1) AS content
    FROM sessions AS child
    ${scriptAgentJoin(sql, origin.originToolCallId)}
    LEFT JOIN chat_runs AS run ON run.run_id = (
      SELECT first.run_id FROM chat_runs AS first
      WHERE first.session_id = child.session_id
      ORDER BY first.started_at, first.run_id
      LIMIT 1
    )
    WHERE child.parent_run_id = ${origin.originRunId}
      AND child.session_type = 'agent'
    ORDER BY child.started_at, child.session_id
  `.pipe(Effect.mapError(journalError("Could not read the script's agents")))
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
          : yield* observeChildRunEffects(sql, row.run_id).pipe(
              Effect.mapError(journalError("Could not read what a script agent changed"))
            )
      return {
        toolCallId: row.parent_tool_call_id,
        id,
        run: scriptChildRun(row.run_status ?? undefined, row.content ?? undefined),
        effect: observed.effectDisposition,
        sourceRefs: observed.sourceRefs
      } satisfies ScriptChild
    })
  )
})

const readNestedCalls = Effect.fn("ScriptJournal.nested")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptOrigin,
  step?: { readonly base: string; readonly attempt: number }
) {
  const scripts = yield* sql<{ readonly attempt: number }>`
    SELECT attempt FROM code_mode_scripts
    WHERE origin_run_id = ${origin.originRunId} AND origin_tool_call_id = ${origin.originToolCallId}
  `.pipe(Effect.mapError(journalError("Could not read the script's attempt")))
  const attempts = Math.max(step?.attempt ?? 1, ...scripts.map((script) => script.attempt))
  const scope =
    step === undefined
      ? descendantCalls(sql, origin.originRunId, origin.originToolCallId, NESTING.code)
      : sql.in([
          step.base,
          ...Array.from({ length: attempts }, (_, index) => nestedRerunId(step.base, index + 1))
        ])
  const rows = yield* sql<NestedRow>`
    SELECT call.tool_call_id, call.status,
           json_extract(call.result_json, '$.is_error') AS is_error,
           EXISTS (SELECT 1 FROM pending_approvals AS decision
             WHERE decision.run_id = call.run_id AND decision.tool_call_id = call.tool_call_id
               AND decision.delivery_mode = 'pause' AND decision.status = 'rejected') AS rejected,
           ${callChange(sql)} AS change
    FROM tool_calls AS call
    WHERE call.run_id = ${origin.originRunId} AND call.tool_call_id IN ${scope}
  `.pipe(Effect.mapError(journalError("Could not read the script's nested calls")))
  const calls = rows.flatMap((row) =>
    isNestedStatus(row.status)
      ? [
          {
            toolCallId: row.tool_call_id,
            status: row.status,
            isError: row.is_error === 1,
            rejected: row.rejected === 1,
            change: row.change
          }
        ]
      : []
  )
  return nestedRuns(calls, attempts).filter(
    (call): call is JournalCall => step === undefined || call.base === step.base
  )
})

const scriptAgentDecision = Effect.fn("ScriptJournal.agentDecision")(function* (
  sql: SqlClient.SqlClient,
  input: Parameters<ScriptJournal["Service"]["agentDecision"]>[0]
) {
  const children = yield* readScriptChildren(sql, input, (id) => id.key === input.key)
  const decided = agentReuseDecision(children, outputCheck(input.schema))
  switch (decided.kind) {
    case AGENT_REUSE.launch:
      return { kind: "launch" as const, launch: nextLaunch(children) }
    case AGENT_REUSE.refuse:
      return decided
    case AGENT_REUSE.reuse:
      return {
        ...decided,
        sourceRefs:
          children.find((child) => child.toolCallId === decided.toolCallId)?.sourceRefs ?? []
      }
  }
})

const scriptNestedCall = Effect.fn("ScriptJournal.nestedCall")(function* (
  sql: SqlClient.SqlClient,
  input: Parameters<ScriptJournal["Service"]["nestedCall"]>[0]
) {
  const latest = latestNestedRuns(
    yield* readNestedCalls(sql, input, { base: input.toolCallId, attempt: input.attempt })
  )[0]
  if (latest === undefined) return { kind: "run" as const, toolCallId: input.toolCallId }
  if (latest.rejected) return { kind: "run" as const, toolCallId: latest.toolCallId }
  switch (nestedRetryDecision(latest)) {
    case NESTED_RETRY.reuse:
      return { kind: "run" as const, toolCallId: latest.toolCallId }
    case NESTED_RETRY.rerun:
      return latest.status === TOOL_STATUS.ready
        ? { kind: "run" as const, toolCallId: latest.toolCallId }
        : { kind: "run" as const, toolCallId: nestedRerunId(input.toolCallId, input.attempt) }
    case NESTED_RETRY.refuse:
      return {
        kind: "refuse" as const,
        toolCallId: latest.toolCallId,
        effect:
          latest.change === CALL_CHANGE.applied ? WORKFLOW_EFFECT.applied : WORKFLOW_EFFECT.unknown
      }
  }
})

const scriptRetryVerdict = Effect.fn("ScriptJournal.retryVerdict")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptOrigin
) {
  return retryVerdict({
    children: yield* readScriptChildren(sql, origin),
    nested: yield* readNestedCalls(sql, origin)
  })
})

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

const agentMode = (mode: string | null) => AGENT_MODES.find((each) => each === mode) ?? "unrecorded"

const agentStatus = (runStatus: string | null) => {
  const run = scriptChildRun(runStatus ?? undefined, undefined)
  switch (run.status) {
    case SCRIPT_CHILD_RUN.active:
      return "running"
    case SCRIPT_CHILD_RUN.missing:
      return "failed"
    case SCRIPT_CHILD_RUN.completed:
      return "completed"
    case SCRIPT_CHILD_RUN.failed:
    case SCRIPT_CHILD_RUN.interrupted:
    case SCRIPT_CHILD_RUN.cancelled:
      return "failed"
  }
}

const readAgents = Effect.fn("ScriptJournal.agents")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptOrigin
) {
  const rows = yield* sql<AgentRow>`
    SELECT child.parent_tool_call_id, agent.agent_key, child.public_ref, child.name,
           json_extract(child.metadata, '$.agent.mode') AS mode, run.status AS run_status, run.run_id
    FROM sessions AS child
    ${scriptAgentJoin(sql, origin.originToolCallId)}
    LEFT JOIN chat_runs AS run ON run.run_id = (
      SELECT first.run_id FROM chat_runs AS first
      WHERE first.session_id = child.session_id
      ORDER BY first.started_at, first.run_id
      LIMIT 1
    )
    WHERE child.parent_run_id = ${origin.originRunId}
      AND child.session_type = 'agent'
    ORDER BY child.started_at, child.session_id
  `.pipe(Effect.mapError(journalError("Could not read the script's agents")))
  const byKey = new Map<string, ScriptAgentView>()
  for (const row of rows) {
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
      mode: agentMode(row.mode),
      status: agentStatus(row.run_status),
      sessionRef: row.public_ref
    })
  }
  return [...byKey.values()]
})

const DefinitionSchema = Schema.Struct({
  code: Schema.String,
  args: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  max_agents: Schema.optionalKey(Schema.Int)
})

const DEFAULT_MAX_AGENTS = 100

const readDefinition = Effect.fn("ScriptJournal.definition")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptOrigin
) {
  const rows = yield* sql<{ readonly arguments_json: string }>`
    SELECT arguments_json FROM tool_calls
    WHERE run_id = ${origin.originRunId} AND tool_call_id = ${origin.originToolCallId}
  `.pipe(Effect.mapError(journalError("Could not read the script's code")))
  const row = rows[0]
  if (row === undefined) return undefined
  const decoded = yield* decodeJson(DefinitionSchema, row.arguments_json).pipe(Effect.option)
  if (Option.isNone(decoded)) return undefined
  return {
    code: decoded.value.code,
    args: decoded.value.args ?? {},
    maxAgents: decoded.value.max_agents ?? DEFAULT_MAX_AGENTS
  }
})

export const makeScriptJournal = ({
  reader,
  writer
}: Pick<PersistenceDeps, "reader" | "writer">): ScriptJournal["Service"] =>
  ScriptJournal.of({
    agentDecision: (input) => scriptAgentDecision(reader, input),
    nestedCall: (input) => scriptNestedCall(reader, input),
    retryVerdict: (origin) => scriptRetryVerdict(reader, origin),
    awaitingDecision: (origin) => {
      return reader<{ readonly present: number }>`SELECT 1 AS present FROM pending_approvals
        WHERE run_id = ${origin.originRunId} AND delivery_mode = 'pause' AND status = 'pending'
          AND tool_call_id IN ${descendantCalls(reader, origin.originRunId, origin.originToolCallId)}
        LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(journalError("Could not read the script's pending decisions"))
      )
    },
    observeChild: (runId) =>
      observeChildRunEffects(reader, runId).pipe(
        Effect.mapError(journalError("Could not read what a script agent changed"))
      ),
    activeChildRuns: (origin) =>
      activeScriptChildRuns(reader, origin).pipe(
        Effect.mapError(journalError("Could not read the script's running agents"))
      ),
    agents: (origin) => readAgents(reader, origin),
    definition: (origin) => readDefinition(reader, origin),
    executions: (origin) =>
      writer.withToolResults(readScriptExecutions(reader, origin)).pipe(
        Effect.flatMap((saved) =>
          readNestedCallFacts(reader, {
            runId: origin.originRunId,
            toolCallId: origin.originToolCallId
          }).pipe(
            Effect.map((calls) =>
              saved.map((execution) => ({
                ...execution,
                data: withCallFacts(calls, execution.data)
              }))
            ),
            Effect.mapError(journalError("Could not read what a script's calls did"))
          )
        )
      )
  })
