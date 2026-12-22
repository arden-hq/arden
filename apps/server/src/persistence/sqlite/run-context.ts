import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { AGENT_MODE, type AgentMode } from "@arden-hq/protocol/chat"
import { Effect, Result, Schema } from "effect"
import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"

import type { SourceRunRow } from "./continuity.js"
import { JOB_PURPOSE, type JobClassification } from "../job-classification.js"
import { PLACE_KIND } from "../runs/ending.js"
import { WorkStoreError } from "../work/store.js"
import { decodeJson } from "./json.js"
import { executionBudgetExpired, executionBudgetMissing } from "./execution-budgets.js"
import { readAgentSessionMetadata } from "../../sessions/agent-mode.js"
import { runPolicyRevoked } from "./run-policy.js"
import { replyOwnerStatus } from "./run-cause.js"
import { taskConversationSql, taskHasHold } from "./work-records.js"
import { taskOpenSql } from "./task-status-sql.js"
import { boundAttemptJson, decodeBoundAttempt } from "./automation-rows.js"
import {
  type RunContext,
  RunContextSchema,
  type RunOrigin,
  RunOriginSchema,
  RunTaskBindingSchema
} from "../runs/stored-context.js"
import { userChatSql } from "./chat-ownership.js"

const workErr = (reason: WorkStoreError["reason"], message: string, cause?: unknown) =>
  new WorkStoreError({ reason, message, ...(cause === undefined ? {} : { cause }) })

const mapWork = (reason: WorkStoreError["reason"], message: string) => (cause: unknown) =>
  workErr(reason, message, cause)

export interface RunColumns {
  readonly runId: Statement.Fragment
  readonly sessionId: Statement.Fragment
  readonly metadata: Statement.Fragment
}

export const runColumns = (
  sql: SqlClient.SqlClient,
  alias: string
): RunColumns & { readonly status: Statement.Fragment } => ({
  runId: sql`${sql(alias)}.run_id`,
  sessionId: sql`${sql(alias)}.session_id`,
  status: sql`${sql(alias)}.status`,
  metadata: sql`${sql(alias)}.metadata_json`
})

export const runDestinationSessionId = (
  sql: SqlClient.SqlClient,
  run: RunColumns
): Statement.Statement<Row> => {
  const owner = sql`COALESCE(json_extract(${run.metadata}, '$.run_context.belongs_to'),
    json_extract(${run.metadata}, '$.run_context.origin'))`
  const origin = (field: string) => sql`json_extract(${owner}, ${sql.literal(`'$.${field}'`)})`
  return sql`CASE ${origin("kind")}
  WHEN 'chat' THEN ${origin("session_id")}
  WHEN 'automation' THEN (SELECT task.thread_id FROM scheduled_tasks AS task
    WHERE task.task_id = ${origin("automation_id")})
  WHEN 'task' THEN COALESCE(${taskConversationSql(sql, origin("item_id"))}, ${run.sessionId})
  WHEN 'unrecorded' THEN ${run.sessionId}
END`
}

export interface DestinationRow {
  readonly session_id: string
  readonly public_ref: string
  readonly name: string | null
  readonly space_id: string | null
}

const readDestinationSessionId = Effect.fn("RunDestination.readSession")(function* (
  sql: SqlClient.SqlClient,
  run: {
    readonly runId: string
    readonly sessionId: string | null
    readonly origin: RunOrigin
    readonly belongsTo?: RunOrigin | undefined
  }
) {
  const ctx = {
    origin: run.origin,
    ...(run.belongsTo === undefined ? {} : { belongs_to: run.belongsTo })
  }
  const [placed] = yield* sql<{ readonly session_id: string | null }>`
    SELECT ${runDestinationSessionId(sql, {
      runId: sql`${run.runId}`,
      sessionId: sql`${run.sessionId}`,
      metadata: sql`json(${JSON.stringify({ run_context: ctx })})`
    })} AS session_id`
  return placed?.session_id ?? undefined
})

export type ChatPlace = {
  readonly sessionId: string
  readonly kind: typeof PLACE_KIND.chat
  readonly row: DestinationRow
}

export type Place =
  | ChatPlace
  | {
      readonly sessionId: string
      readonly kind: typeof PLACE_KIND.own | typeof PLACE_KIND.parent | typeof PLACE_KIND.sender
      readonly row: undefined
    }
  | {
      readonly sessionId: string | undefined
      readonly kind: typeof PLACE_KIND.gone
      readonly row: undefined
    }

const gone: Place = { sessionId: undefined, kind: "gone", row: undefined }

export const chatRow = Effect.fn("RunDestination.chatRow")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const [row] = yield* sql<DestinationRow>`
    SELECT session.session_id, session.public_ref, session.name, session.space_id
    FROM sessions AS session LEFT JOIN spaces AS space ON space.space_id = session.space_id
    WHERE session.session_id = ${sessionId} AND session.archived_at IS NULL
      AND session.session_type IN ('chat', 'channel')
      AND (session.space_id IS NULL OR space.archived_at IS NULL)`
  return row
})

const chatPlace = (sql: SqlClient.SqlClient, sessionId: string) =>
  chatRow(sql, sessionId).pipe(
    Effect.map((row): Place =>
      row === undefined
        ? { sessionId, kind: "gone", row: undefined }
        : { sessionId, kind: "chat", row }
    )
  )

interface ChildAgent {
  readonly mode: AgentMode
  readonly parent: string
}

const readAgentChild = Effect.fn("RunDestination.agentChild")(function* (
  sql: SqlClient.SqlClient,
  run: { readonly runId: string; readonly sessionId: string }
) {
  const [child] = yield* sql<{
    readonly session_type: string
    readonly parent_session_id: string | null
    readonly metadata: string | null
  }>`SELECT session_type, parent_session_id, metadata FROM sessions WHERE session_id = ${run.sessionId}`
  if (child?.session_type !== SESSION_TYPE.agent || child.parent_session_id === null)
    return undefined
  if ((yield* replyOwnerStatus(sql, run)) !== undefined) return undefined
  const agent = readAgentSessionMetadata(
    yield* decodeJson(Schema.Record(Schema.String, Schema.Json), child.metadata ?? "{}").pipe(
      Effect.orElseSucceed(() => ({}))
    )
  )
  return {
    mode: agent?.mode ?? AGENT_MODE.work,
    parent: child.parent_session_id
  } satisfies ChildAgent
})

export const RUN_RECORD = {
  recorded: "recorded",
  unrecorded: "unrecorded",
  corrupt: "corrupt"
} as const

type RunRecord =
  | { readonly kind: typeof RUN_RECORD.recorded; readonly context: RunContext }
  | { readonly kind: typeof RUN_RECORD.unrecorded }
  | { readonly kind: typeof RUN_RECORD.corrupt; readonly error: string }

export interface RunAddress {
  readonly source: SourceRunRow
  readonly record: RunRecord
  readonly origin: RunOrigin | undefined
  readonly owner: RunOrigin | undefined
  readonly place: Place
  readonly agent: ChildAgent | undefined
  readonly damaged: boolean
  readonly reply: {
    readonly context: RunContext | undefined
    readonly owner: RunOrigin | undefined
  }
}

export const addressOfRun = Effect.fn("RunDestination.addressOfRun")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [source] = yield* sql<SourceRunRow>`
    SELECT run.run_id, run.session_id, run.status, session.public_ref AS source_ref,
      session.name AS source_name, json_extract(run.metadata_json, '$.run_context') AS context_json
    FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
    WHERE run.run_id = ${runId}`
  if (source === undefined) return undefined
  let record: RunRecord = { kind: "unrecorded" }
  if (source.context_json !== null) {
    const decoded = yield* decodeJson(RunContextSchema, source.context_json).pipe(Effect.result)
    record = Result.isSuccess(decoded)
      ? { kind: "recorded", context: decoded.success }
      : { kind: "corrupt", error: "The run's context is corrupt" }
  }
  const context = record.kind === RUN_RECORD.recorded ? record.context : undefined
  const origin =
    record.kind === RUN_RECORD.corrupt
      ? undefined
      : (context?.origin ?? { kind: RUN_ORIGIN.unrecorded })
  const belongsTo = context?.belongs_to
  const owner = belongsTo ?? origin
  const { place, agent } = yield* placeOf(sql, {
    runId,
    sessionId: source.session_id,
    origin,
    belongsTo
  })
  const damaged = record.kind === RUN_RECORD.corrupt && agent !== undefined
  const fallback: RunContext | undefined = damaged
    ? { origin: { kind: "chat", session_id: agent.parent, turn_id: "unrecorded" }, task: null }
    : undefined
  return {
    source,
    record,
    origin,
    owner,
    place,
    agent,
    damaged,
    reply:
      fallback === undefined ? { context, owner } : { context: fallback, owner: fallback.origin }
  } satisfies RunAddress
})

const placeOf = Effect.fn("RunDestination.placeOf")(function* (
  sql: SqlClient.SqlClient,
  run: {
    readonly runId: string
    readonly sessionId: string
    readonly origin: RunOrigin | undefined
    readonly belongsTo: RunOrigin | undefined
  }
) {
  const { origin } = run
  const agent =
    origin === undefined || origin.kind === RUN_ORIGIN.chat
      ? yield* readAgentChild(sql, run)
      : undefined
  let place: Place
  if (agent !== undefined) {
    const parent =
      origin === undefined
        ? agent.parent
        : yield* readDestinationSessionId(sql, {
            runId: run.runId,
            sessionId: run.sessionId,
            origin
          })
    place = parent === undefined ? gone : { sessionId: parent, kind: "parent", row: undefined }
  } else if (origin === undefined) {
    place = { sessionId: run.sessionId, kind: "own", row: undefined }
  } else {
    const sessionId = yield* readDestinationSessionId(sql, { ...run, origin })
    if (sessionId === undefined) place = gone
    else if (origin.kind === RUN_ORIGIN.chat && origin.session_id !== run.sessionId)
      place = { sessionId, kind: "sender", row: undefined }
    else if (sessionId === run.sessionId) place = { sessionId, kind: "own", row: undefined }
    else place = yield* chatPlace(sql, sessionId)
  }
  return { place, agent }
})

type Entity =
  | { readonly kind: "task"; readonly itemId: string }
  | { readonly kind: "automation"; readonly automationId: string; readonly ownChats: boolean }

export const entityPlaces = Effect.fn("RunDestination.entityPlaces")(function* (
  sql: SqlClient.SqlClient,
  entity: Entity
) {
  const primary = yield* readDestinationSessionId(sql, {
    runId: "",
    sessionId: null,
    origin:
      entity.kind === "task"
        ? { kind: "task", item_id: entity.itemId, occurrence_id: "" }
        : { kind: "automation", automation_id: entity.automationId, occurrence_id: "" }
  })
  const sessionIds = primary === undefined ? [] : [primary]
  if (entity.kind === "automation" && entity.ownChats) {
    const own = yield* sql<{ readonly session_id: string }>`
      SELECT session_id FROM sessions
      WHERE session_type = 'channel' AND origin_automation_id = ${entity.automationId}
      ORDER BY session_id`
    sessionIds.push(...own.map((r) => r.session_id).filter((id) => id !== primary))
  }
  return sessionIds.length === 0
    ? [gone]
    : yield* Effect.forEach(sessionIds, (id) => chatPlace(sql, id))
})

const taskBindingRevoked = (sql: SqlClient.SqlClient, metadata: Statement.Fragment) => sql`(
  json_extract(${metadata}, '$.run_context.task.item_id') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM space_tasks AS authority_task
    LEFT JOIN spaces AS authority_space ON authority_space.space_id = authority_task.space_id
    WHERE authority_task.item_id = json_extract(${metadata}, '$.run_context.task.item_id')
      AND authority_task.generation = json_extract(${metadata}, '$.run_context.task.generation')
      AND ${taskOpenSql("authority_task")} AND authority_task.owner = 'worker'
      AND NOT ${taskHasHold(sql, sql`authority_task`)}
      AND (authority_task.space_id IS NULL OR authority_space.archived_at IS NULL))
)`

export const RUN_AUTHORITY_STATE = {
  active: "active",
  settling: "settling",
  revoked: "revoked"
} as const
export type RunAuthorityState = (typeof RUN_AUTHORITY_STATE)[keyof typeof RUN_AUTHORITY_STATE]

export const runAuthorityState = (
  sql: SqlClient.SqlClient,
  metadata: Statement.Fragment,
  runId: Statement.Fragment,
  sessionId: Statement.Fragment
): Statement.Statement<Row> => sql`(CASE
  WHEN ${executionBudgetExpired(sql, metadata)} OR ${runPolicyRevoked(sql, metadata, sessionId)} THEN 'revoked'
  WHEN NOT ${taskBindingRevoked(sql, metadata)} THEN 'active'
  WHEN (${taskBindingRevoked(sql, metadata)} AND EXISTS (
    SELECT 1 FROM space_task_events AS own_change
    JOIN space_tasks AS task ON task.item_id = own_change.item_id
    WHERE own_change.item_id = json_extract(${metadata}, '$.run_context.task.item_id')
      AND own_change.run_ref = ${runId} AND own_change.created_at = task.updated_at
      AND own_change.event_type IN ('done', 'cancelled')
  )) THEN 'settling'
  ELSE 'revoked'
END)`

export const readRunAuthority = Effect.fn("RunContext.readRunAuthority")(
  function* (sql: SqlClient.SqlClient, runId: string) {
    const [row] = yield* sql<{
      readonly authority: RunAuthorityState
      readonly item_id: string | null
      readonly budget_missing: number
    }>`SELECT ${runAuthorityState(sql, sql`metadata_json`, sql`run_id`, sql`session_id`)} AS authority,
        json_extract(metadata_json, '$.run_context.task.item_id') AS item_id,
        ${executionBudgetMissing(sql, sql`metadata_json`)} AS budget_missing
      FROM chat_runs WHERE run_id = ${runId}`
    return row
  },
  Effect.mapError(mapWork("storage", "Could not inspect Task authority"))
)

export const assertRunTaskBinding = Effect.fn(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  itemId?: string
) {
  const row = yield* readRunAuthority(sql, runId)
  if (
    !row ||
    row.authority !== RUN_AUTHORITY_STATE.active ||
    (row.item_id !== null && itemId !== undefined && row.item_id !== itemId)
  )
    return yield* workErr("conflict", "This Task attempt no longer has authority for that action")
  return { taskItemId: row.item_id ?? undefined }
})

export const assertRunModelAuthority = Effect.fn(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const row = yield* readRunAuthority(sql, runId)
  if (row === undefined || row.authority === RUN_AUTHORITY_STATE.revoked)
    return yield* workErr("conflict", "This Run no longer has authority for model requests")
})

export const queueOccurrenceId = (row: {
  readonly id: number
  readonly created_at: string
}): string => `queue:${row.id}@${row.created_at}`

export const scheduledRunOrigin = (options: {
  readonly job: JobClassification
  readonly automationId: string
  readonly occurrenceId: string
  readonly chainDepth: number
}): RunOrigin => {
  const wokenAt = options.chainDepth === 0 ? {} : { chain_depth: options.chainDepth }
  return options.job.purpose === JOB_PURPOSE.taskExecution
    ? {
        kind: "task",
        item_id: options.job.owner_task_id,
        occurrence_id: options.occurrenceId,
        ...wokenAt
      }
    : {
        kind: "automation",
        automation_id: options.automationId,
        occurrence_id: options.occurrenceId,
        ...wokenAt
      }
}

export const captureRunTask = Effect.fn("RunContext.captureTask")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly itemId: string | undefined
  readonly spaceId?: string | null
}) {
  if (options.itemId === undefined) return null
  const [row] = yield* options.sql<{ readonly item_id: string; readonly generation: number }>`
    SELECT task.item_id, task.generation FROM space_tasks AS task
    LEFT JOIN spaces AS space ON space.space_id = task.space_id
    WHERE task.item_id = ${options.itemId} AND ${taskOpenSql("task")} AND task.owner = 'worker'
      AND NOT ${taskHasHold(options.sql, options.sql`task`)}
      AND (task.space_id IS NULL OR space.archived_at IS NULL)
      AND (${options.spaceId === undefined ? 1 : 0} = 1 OR task.space_id IS ${options.spaceId ?? null})`.pipe(
    Effect.mapError(mapWork("storage", "Could not bind the Run to its Task"))
  )
  return yield* Schema.decodeUnknownEffect(RunTaskBindingSchema)(row).pipe(
    Effect.mapError(
      mapWork("invalid", "The Run requires an open worker-owned Task in its current Space")
    )
  )
})

export const continuedContext = Effect.fn("RunContext.continued")(function* (
  sql: SqlClient.SqlClient,
  previousJson: string
) {
  const previous = yield* decodeJson(RunContextSchema, previousJson).pipe(
    Effect.mapError(mapWork("invalid", "Run context is corrupt"))
  )
  return {
    origin: previous.origin,
    task: yield* captureRunTask({ sql, itemId: previous.task?.item_id }),
    ...(previous.belongs_to === undefined ? {} : { belongs_to: previous.belongs_to })
  } satisfies RunContext
})

interface RunCause {
  readonly type: "message" | "run" | "tool_call" | "workflow"
  readonly id: string
}

const causingRunSql = (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly cause: RunCause | undefined
    readonly senderRef: string | undefined
    readonly workflowRef: string | undefined
  }
) => {
  if (input.cause?.type === "run") return sql`${input.cause.id}`
  if (input.cause?.type === "tool_call")
    return sql`(SELECT call.run_id FROM tool_calls AS call
      WHERE call.tool_call_id = ${input.cause.id} AND call.session_id IN (${input.sessionId},
        (SELECT session_id FROM sessions WHERE public_ref = ${input.senderRef ?? null}))
      ORDER BY call.started_at DESC LIMIT 1)`
  if (input.cause?.type === "workflow" && input.workflowRef !== undefined)
    return sql`(SELECT origin_run_id FROM code_mode_scripts WHERE script_ref = ${input.workflowRef})`
  return undefined
}

export const withCausedBelongsTo = Effect.fn("RunContext.withCausedBelongsTo")(function* (
  sql: SqlClient.SqlClient,
  context: RunContext,
  input: {
    readonly sessionId: string
    readonly causingRunId: string | undefined
    readonly sender:
      | {
          readonly caused_by?: RunCause
          readonly from: { readonly source: string; readonly id: string }
        }
      | undefined
  }
) {
  if (context.origin.kind !== RUN_ORIGIN.chat || context.belongs_to !== undefined) return context
  const causingRun = causingRunSql(sql, {
    sessionId: input.sessionId,
    cause:
      input.sender?.caused_by ??
      (input.causingRunId === undefined ? undefined : { type: "run", id: input.causingRunId }),
    senderRef: input.sender?.from.id,
    workflowRef:
      input.sender?.from.source === INTERACTION_SOURCE.workflow ? input.sender.from.id : undefined
  })
  if (causingRun === undefined) return context
  const [row] = yield* sql<{ readonly belongs_to: string | null }>`
    SELECT owned.belongs_to FROM (
      SELECT COALESCE(json_extract(cause.metadata_json, '$.run_context.belongs_to'),
          json_extract(cause.metadata_json, '$.run_context.origin')) AS belongs_to
      FROM chat_runs AS cause
      WHERE cause.run_id = ${causingRun}
        AND NOT EXISTS (SELECT 1 FROM sessions AS chat
          WHERE chat.session_id = ${input.sessionId} AND ${userChatSql("chat")})
    ) AS owned
    WHERE json_extract(owned.belongs_to, '$.kind') IS NOT 'chat'
      OR EXISTS (SELECT 1 FROM sessions AS chat
        WHERE chat.session_id = json_extract(owned.belongs_to, '$.session_id')
          AND ${userChatSql("chat")})`.pipe(
    Effect.mapError(mapWork("storage", "Could not read the causing run"))
  )
  if (row?.belongs_to == null) return context
  const belongsTo = yield* decodeJson(RunOriginSchema, row.belongs_to).pipe(
    Effect.mapError(mapWork("invalid", "Causing run origin is corrupt"))
  )
  return { ...context, belongs_to: belongsTo }
})

export const captureChildTask = Effect.fn("RunContext.captureChildTask")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly parentRunId: string
  readonly requestedItemId: string | undefined
  readonly spaceId: string | null
}) {
  const [inherited] = yield* options.sql<{ readonly item_id: string | null }>`
    SELECT json_extract(metadata_json, '$.run_context.task.item_id') AS item_id
    FROM chat_runs WHERE run_id = ${options.parentRunId}`.pipe(
    Effect.mapError(mapWork("storage", "Could not read parent Task authority"))
  )
  if (
    inherited?.item_id &&
    options.requestedItemId &&
    inherited.item_id !== options.requestedItemId
  )
    return yield* workErr("invalid", "A Task worker cannot delegate authority for another Task")
  return yield* captureRunTask({
    sql: options.sql,
    ...(inherited?.item_id ? {} : { spaceId: options.spaceId }),
    itemId: inherited?.item_id ?? options.requestedItemId
  })
})

export const readScheduledIdentity = Effect.fn("RunContext.readScheduledIdentity")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly automationId: string
    readonly attemptId: number
  }) {
    const [row] = yield* options.sql<{ readonly task_id: string; readonly bound: string }>`
      SELECT task_id, ${boundAttemptJson(options.sql, "automation_runs")} AS bound
      FROM automation_runs
      WHERE id = ${options.attemptId} AND task_id = ${options.automationId} AND status = 'running'`.pipe(
      Effect.mapError(mapWork("storage", "Could not read admitted attempt"))
    )
    return row === undefined
      ? undefined
      : yield* decodeBoundAttempt(row, "get").pipe(
          Effect.mapError(mapWork("storage", "Scheduled attempt identity is corrupt"))
        )
  }
)

export const captureScheduledContext = Effect.fn("RunContext.captureScheduled")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly automationId: string
    readonly attemptId: number
  }) {
    const bound = yield* readScheduledIdentity(options)
    if (bound === undefined)
      return yield* workErr("invalid", "Scheduled attempt is no longer active")
    const task = yield* captureRunTask({ sql: options.sql, itemId: bound.itemId ?? undefined })
    if (task !== null && task.generation !== bound.generation)
      return yield* workErr("conflict", "The admitted Task attempt no longer has authority")
    return { origin: bound.origin, task }
  }
)

export const recordChildAttempt = Effect.fn("RunContext.recordChildAttempt")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly runId: string
    readonly sessionId: string
    readonly context: RunContext
    readonly now: string
  }) {
    yield* options.sql`
      INSERT INTO automation_runs (
        task_id, automation_ref, origin, item_id, task_generation,
        chat_run_id, chat_session_id, started_at, status, purpose, context_mode
      ) VALUES (
        NULL, NULL, ${JSON.stringify(options.context.origin)},
        ${options.context.task?.item_id ?? null}, ${options.context.task?.generation ?? null},
        ${options.runId}, ${options.sessionId}, ${options.now}, 'running',
        ${options.context.task === null ? null : "task_execution"}, 'continue'
      )`
  },
  Effect.mapError(mapWork("storage", "Could not record the Worker attempt"))
)

export const wokenOccurrence = Effect.fn("RunContext.wokenOccurrence")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionId: string
  readonly sourceRunId: string
  readonly now: string
}) {
  const [row] = yield* options.sql<{
    readonly attempt_id: number
    readonly automation_id: string
    readonly leased: number
  }>`SELECT attempt.id AS attempt_id, attempt.task_id AS automation_id,
      EXISTS (SELECT 1 FROM automation_event_queue AS queue
        WHERE queue.task_id = attempt.task_id
          AND json_extract(queue.context, '$.automation_run_id') = attempt.id
          AND queue.claimed_at IS NOT NULL AND queue.lease_expires_at > ${options.now}) AS leased
    FROM chat_runs AS source
    JOIN chat_runs AS root ON root.run_id = json_extract(source.authority_json, '$.delegation.chain[0]')
    JOIN automation_runs AS attempt ON attempt.status = 'running' AND attempt.task_id IS NOT NULL
      AND attempt.chat_session_id = root.session_id
      AND json(attempt.origin) = json_extract(root.metadata_json, '$.run_context.origin')
    WHERE source.run_id = ${options.sourceRunId} AND root.session_id = ${options.sessionId}
    LIMIT 1`.pipe(
    Effect.mapError(mapWork("storage", "Could not read the occurrence that started this agent"))
  )
  if (row === undefined) return undefined
  if (row.leased !== 1)
    return yield* workErr("conflict", "The agent's result waits for its Automation to resume")
  return { automationId: row.automation_id, attemptId: row.attempt_id }
})
