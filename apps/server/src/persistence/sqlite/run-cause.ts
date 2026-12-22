import type { Row } from "effect/unstable/sql/SqlConnection"
import type {
  SqlError as DetachedWorkflowCallsSqlError,
  SqlClient,
  Statement
} from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import { Effect } from "effect"
import { isActiveRunStatus } from "@arden-hq/protocol/runs"

import type { RunCause } from "../runs/queries.js"
import type { ScriptRecord } from "../scripts/store.js"
import { WORKFLOW_DELIVERY_CLIENT_PREFIX } from "../chat/workflow-delivery.js"
import { DETACHED_WORKFLOW_OWNER_TOOLS, NESTING, type NestingKind } from "../tools/tool-roles.js"
import { RUN_EXECUTION_MODE } from "../../execution/policy.js"
import { SessionLifecycleEventError, type SessionLifecycleEvents } from "../sessions/events.js"
import { activeRunStatusList, openPendingApprovalSql, TOOL_STATUS } from "./status-sets.js"
import { causedChainDepth } from "../automations/chain-depth.js"
import { closeQuestionInTransaction } from "./question-settle.js"
import { preserveToolError, toolError, type ToolOperation } from "./tool-rows.js"
import { runDescendants } from "./tree-walk.js"

const storedScripts = (
  sql: SqlClient.SqlClient,
  runId: string,
  toolCallIds: ReadonlyArray<string>
) =>
  sql<{ readonly tool_call_id: string; readonly script_tool_call_id: string }>`
    SELECT tool_call_id, script_tool_call_id FROM tool_calls
    WHERE run_id = ${runId} AND tool_call_id IN ${sql.in(toolCallIds)}
      AND script_tool_call_id IS NOT NULL`

export const requireLiveWorkflowOwner = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  identity: { readonly runId: string; readonly toolCallId: string },
  operation: ToolOperation,
  planned?: { readonly script: string | undefined }
) {
  const owner =
    planned === undefined
      ? (yield* storedScripts(sql, identity.runId, [identity.toolCallId]).pipe(
          Effect.mapError(preserveToolError(operation, identity))
        ))[0]?.script_tool_call_id
      : planned.script
  if (owner === undefined) return
  const rows = yield* sql<{ readonly status: string }>`
    SELECT status FROM code_mode_scripts
    WHERE origin_run_id = ${identity.runId} AND origin_tool_call_id = ${owner}
  `.pipe(Effect.mapError(preserveToolError(operation, identity)))
  if (rows[0] !== undefined && rows[0].status !== TOOL_STATUS.running)
    return yield* toolError(operation, "conflict", "The owning script has stopped", identity)
})

export const detachedOwnedCalls = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  owners: ReadonlyMap<string, string>
): Effect.fn.Return<ReadonlySet<string>, DetachedWorkflowCallsSqlError.SqlError> {
  if (owners.size === 0) return new Set()
  const rows = yield* sql<{ readonly tool_call_id: string }>`
    SELECT tool_call_id FROM tool_calls
    WHERE run_id = ${runId}
      AND tool_call_id IN ${sql.in([...new Set(owners.values())])}
      AND tool_name IN ${sql.in(DETACHED_WORKFLOW_OWNER_TOOLS)}
      AND ((status = 'completed' AND NOT EXISTS (
        SELECT 1 FROM code_mode_scripts AS script
        WHERE script.origin_run_id = tool_calls.run_id
          AND script.origin_tool_call_id = tool_calls.tool_call_id
      )) OR EXISTS (
        SELECT 1 FROM code_mode_scripts AS script
        WHERE script.origin_run_id = tool_calls.run_id
          AND script.origin_tool_call_id = tool_calls.tool_call_id
          AND script.status = 'running'
      ))
  `
  const completed = new Set(rows.map((row) => row.tool_call_id))
  return new Set([...owners].flatMap(([id, owner]) => (completed.has(owner) ? [id] : [])))
})

export const detachedWorkflowCalls = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  toolCallIds: ReadonlyArray<string>
): Effect.fn.Return<ReadonlySet<string>, DetachedWorkflowCallsSqlError.SqlError> {
  if (toolCallIds.length === 0) return new Set()
  const rows = yield* storedScripts(sql, runId, toolCallIds)
  return yield* detachedOwnedCalls(
    sql,
    runId,
    new Map(rows.map((row) => [row.tool_call_id, row.script_tool_call_id]))
  )
})

export const descendantCalls = (
  sql: SqlClient.SqlClient,
  runId: string | Statement.Fragment,
  ancestor: string | Statement.Fragment,
  firstNesting?: NestingKind
): Statement.Fragment => sql`(
  WITH RECURSIVE descendant(tool_call_id) AS (
    SELECT tool_call_id FROM tool_calls
    WHERE run_id = ${runId} AND parent_tool_call_id = ${ancestor}
      ${firstNesting === undefined ? sql`` : sql`AND nesting = ${firstNesting}`}
    UNION
    SELECT child.tool_call_id FROM tool_calls AS child
    JOIN descendant ON child.parent_tool_call_id = descendant.tool_call_id
    WHERE child.run_id = ${runId}
  )
  SELECT tool_call_id FROM descendant)`

export const descendantCallsOfColumns = (runId: string, ancestor: string): string => `(
  WITH RECURSIVE descendant(tool_call_id) AS (
    SELECT tool_call_id FROM tool_calls WHERE run_id = ${runId} AND parent_tool_call_id = ${ancestor}
    UNION
    SELECT child.tool_call_id FROM tool_calls AS child
    JOIN descendant ON child.parent_tool_call_id = descendant.tool_call_id
    WHERE child.run_id = ${runId}
  )
  SELECT tool_call_id FROM descendant)`

const IDLE_GAP = "50 millis"
const BUSY_GAP = "1 second"

export const runIsActive = (reader: SqlClient.SqlClient): Effect.Effect<boolean, SqlError, never> =>
  reader<{ readonly active: number }>`
    SELECT 1 AS active FROM chat_runs WHERE status IN ${activeRunStatusList} LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0)
  )

export const pauseBetweenBatches = (active: boolean): Effect.Effect<void, never, never> =>
  Effect.sleep(active ? BUSY_GAP : IDLE_GAP)

const CANCELLED_APPROVAL_RESOLUTION = '{"approved":false,"feedback":null}'

export const hasOpenRunAsks = Effect.fn("RunAsks.hasOpen")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql`SELECT 1 FROM run_questions
    WHERE run_id = ${runId} AND resolution IS NULL AND closed_at IS NULL
    UNION ALL
    SELECT 1 FROM pending_approvals
    WHERE run_id = ${runId} AND ${openPendingApprovalSql()}
    LIMIT 1`
  return rows.length > 0
})

export const closeRunAsks = Effect.fn("RunAsks.close")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly runs: Statement.Fragment
  readonly now: string
}) {
  const { sql, runs, now } = options
  const open = yield* sql<{ readonly question_id: string }>`SELECT question_id FROM run_questions
    WHERE run_id IN (${runs}) AND resolution IS NULL AND closed_at IS NULL`
  for (const question of open)
    yield* closeQuestionInTransaction({
      sql,
      questionId: question.question_id,
      timer: "cancelled",
      now
    })
  yield* sql`UPDATE pending_approvals SET status = 'rejected',
      resolved_at = COALESCE(resolved_at, ${now}),
      resolution_json = COALESCE(resolution_json, ${CANCELLED_APPROVAL_RESOLUTION})
    WHERE run_id IN (${runs}) AND ${openPendingApprovalSql()}`
})

export const scriptHandoffs = (
  sql: SqlClient.SqlClient,
  first: Statement.Fragment
): Statement.Fragment =>
  sql`handoffs(run_id, script_ref, awaiting_receipt) AS (
    SELECT root.run_id, NULL, 0 FROM (${first}) AS root
    UNION
    SELECT receipt.run_id, script.script_ref, receipt.client_id IS NULL
    FROM handoffs AS parent
    JOIN code_mode_scripts AS script ON script.origin_run_id = parent.run_id
    JOIN sessions AS chat ON chat.public_ref = script.origin_session_ref
    LEFT JOIN chat_idempotency_keys AS receipt ON receipt.session_id = chat.session_id
      AND receipt.client_id = ${WORKFLOW_DELIVERY_CLIENT_PREFIX} || script.script_ref || ':' || script.attempt
  )`

export const scriptAgentRuns = (sql: SqlClient.SqlClient): Statement.Fragment =>
  sql`FROM sessions AS child
    JOIN tool_calls AS spawn ON spawn.run_id = child.parent_run_id
      AND spawn.tool_call_id = child.parent_tool_call_id
      AND spawn.nesting = ${NESTING.workflow}
    JOIN script_agent_calls AS agent ON agent.run_id = spawn.run_id
      AND agent.tool_call_id = spawn.tool_call_id
    LEFT JOIN chat_runs AS run ON run.session_id = child.session_id
      AND COALESCE(run.client_id, json_extract(run.metadata_json, '$.turn_id'))
        = 'spawn:' || child.parent_run_id || ':' || child.parent_tool_call_id`

const scriptSpawn = (sql: SqlClient.SqlClient, scope: Statement.Fragment) =>
  sql`SELECT run.run_id, script.status ${scriptAgentRuns(sql)}
    JOIN code_mode_scripts AS script ON script.origin_run_id = child.parent_run_id
      AND script.origin_tool_call_id = spawn.parent_tool_call_id
    WHERE ${scope} LIMIT 1`

export const scriptOwnsRun = Effect.fn("RunOwner.scriptOwnsRun")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* scriptSpawn(sql, sql`run.run_id = ${runId}`)
  return rows.length > 0
})

export const replyOwnerStatus = Effect.fn("RunOwner.replyOwnerStatus")(function* (
  sql: SqlClient.SqlClient,
  reply:
    | { readonly sessionId: string; readonly runId: string }
    | { readonly sessionId: string; readonly scriptRef: string }
) {
  const first = scriptSpawn(sql, sql`child.session_id = ${reply.sessionId}`)
  const match =
    "runId" in reply ? sql`run_id = ${reply.runId}` : sql`script_ref = ${reply.scriptRef}`
  const [owner] = yield* sql<Pick<ScriptRecord, "status">>`WITH RECURSIVE
    owner AS (${first}), ${scriptHandoffs(sql, sql`SELECT run_id FROM owner`)}
    SELECT status FROM owner WHERE EXISTS (SELECT 1 FROM handoffs WHERE ${match})`
  return owner?.status
})

export const runAuthorityChatSql = (
  sql: SqlClient.SqlClient,
  metadata: Statement.Fragment,
  sessionId: Statement.Fragment
): Statement.Fragment =>
  sql`COALESCE(json_extract(${metadata}, '$.run_policy.authority_session_id'), ${sessionId})`

const delegationRoot = (run: string): string =>
  `FROM chat_runs AS root
    WHERE root.run_id = COALESCE(json_extract(${run}.authority_json, '$.delegation.chain[0]'), ${run}.run_id)`

export const causingAutomation = (
  sql: SqlClient.SqlClient,
  run: string
): ReturnType<SqlClient.SqlClient["literal"]> =>
  sql.literal(`COALESCE(
      json_extract(${run}.authority_json, '$.owns.automation_id'),
      (SELECT COALESCE(
          json_extract(root.authority_json, '$.owns.automation_id'),
          json_extract(root.metadata_json, '$.run_context.origin.automation_id'))
        ${delegationRoot(run)})
    )`)

export const causingWakeDepth = (
  sql: SqlClient.SqlClient,
  run: string
): ReturnType<SqlClient.SqlClient["literal"]> =>
  sql.literal(`MAX(
      COALESCE(json_extract(${run}.authority_json, '$.owns.chain_depth'), 0),
      COALESCE((SELECT MAX(
          COALESCE(json_extract(root.authority_json, '$.owns.chain_depth'), 0),
          COALESCE(json_extract(root.metadata_json, '$.run_context.origin.chain_depth'), 0))
        ${delegationRoot(run)}), 0)
    )`)

const attemptWakeDepth = (sql: SqlClient.SqlClient, attempt: string) =>
  sql.literal(`COALESCE(json_extract(${attempt}.origin, '$.chain_depth'), 0)`)

export const taskWakeDepth = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment
): Statement.Fragment =>
  sql`COALESCE((SELECT ${attemptWakeDepth(sql, "attempt")} FROM automation_runs AS attempt
    WHERE attempt.item_id = ${itemId} ORDER BY attempt.id DESC LIMIT 1), 0)`

export const taskStepDepth = (
  sql: SqlClient.SqlClient,
  step: { readonly itemId: string; readonly afterRunId?: string | undefined }
): Effect.Effect<number, SqlError, never> =>
  step.afterRunId === undefined
    ? sql<{
        readonly depth: number
      }>`SELECT ${taskWakeDepth(sql, sql`${step.itemId}`)} AS depth`.pipe(
        Effect.map(([row]) => row?.depth ?? 0)
      )
    : readCause(sql, step.afterRunId).pipe(
        Effect.map((cause) => causedChainDepth(cause.automationId ?? null, cause.wakeDepth))
      )

export const readCause = (
  sql: SqlClient.SqlClient,
  runId: string
): Effect.Effect<RunCause, SqlError, never> =>
  sql<{
    readonly automation_id: string | null
    readonly chain_depth: number
  }>`
    SELECT ${causingAutomation(sql, "run")} AS automation_id,
      ${causingWakeDepth(sql, "run")} AS chain_depth
    FROM chat_runs AS run
    WHERE run.run_id = ${runId}
  `.pipe(
    Effect.map(([row]): RunCause => ({
      automationId: row?.automation_id ?? undefined,
      wakeDepth: row?.chain_depth ?? 0
    }))
  )

export const readRunCause = Effect.fn("SessionLifecycleEvents.readRunCause")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const cause = yield* readCause(sql, runId).pipe(
    Effect.mapError(
      (failure) =>
        new SessionLifecycleEventError({
          operation: "append",
          message: "Could not read what caused the run",
          cause: failure
        })
    )
  )
  const producedBy = cause.automationId ?? null
  return {
    produced_by: producedBy,
    chain_depth: causedChainDepth(producedBy, cause.wakeDepth)
  }
})

export const appendRunsFencedInTransaction = Effect.fn("SessionLifecycleEvents.appendRunsFenced")(
  function* (
    sql: SqlClient.SqlClient,
    sessionEvents: SessionLifecycleEvents["Service"],
    runs: ReadonlyArray<{ readonly run_id: string; readonly session_id: string }>
  ) {
    for (const run of runs) {
      yield* sessionEvents.appendEventInTransaction({
        type: "run_fenced",
        run_id: run.run_id,
        session_id: run.session_id,
        ...(yield* readRunCause(sql, run.run_id))
      })
    }
  }
)

export const runCancellationRequested = (
  sql: SqlClient.SqlClient,
  metadata: Statement.Fragment
): Statement.Statement<Row> => sql`json_extract(${metadata}, '$.cancelled_by_run_id') IS NOT NULL`

export const fenceRunCancellation = Effect.fn("RunCancellation.fence")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly runId: string
  readonly now: string
}) {
  const { sql, runId, now } = options
  const roots = yield* sql<{
    readonly mode: string | null
  }>`SELECT json_extract(metadata_json, '$.run_policy.execution.mode') AS mode
    FROM chat_runs WHERE run_id = ${runId}`
  const cascade = roots[0]?.mode === RUN_EXECUTION_MODE.worker
  const tree = sql`WITH RECURSIVE ${runDescendants(sql, {
    name: "cancelled_branch",
    from: sql`SELECT ${runId} AS run_id`,
    where: sql`${cascade ? 1 : 0} = 1`
  })}`
  const affected = yield* sql<{
    readonly run_id: string
    readonly session_id: string
    readonly status: string
  }>`
    ${tree}
    UPDATE chat_runs SET metadata_json = json_set(metadata_json, '$.cancelled_by_run_id',
      COALESCE(json_extract(metadata_json, '$.cancelled_by_run_id'), ${runId}))
    WHERE run_id = ${runId}
      OR (${cascade ? 1 : 0} = 1 AND run_id IN (SELECT run_id FROM cancelled_branch))
    RETURNING run_id, session_id, status`
  yield* appendRunsFencedInTransaction(sql, options.sessionEvents, affected)
  yield* closeRunAsks({
    sql,
    runs: sql`${tree} SELECT run_id FROM cancelled_branch`,
    now
  })
  return {
    activeRunIds: affected.filter((run) => isActiveRunStatus(run.status)).map((run) => run.run_id)
  }
})
