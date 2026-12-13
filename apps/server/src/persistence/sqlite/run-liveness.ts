import { Effect, Schema } from "effect"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { runAuthorityState, runColumns } from "./run-context.js"
import { runPolicyRevoked } from "./run-policy.js"
import { RUN_LIVENESS, runMayAct } from "../runs/liveness.js"
import { activeRunStatusList, openDeferredCallStatusList } from "./status-sets.js"
import type { Row } from "effect/unstable/sql/SqlConnection"

const ACTING = Object.values(RUN_LIVENESS).filter(runMayAct)

export const runOwnsLiveWork = (
  sql: SqlClient.SqlClient,
  runId: Statement.Fragment
): Statement.Statement<Row> => sql`(
  EXISTS (SELECT 1 FROM code_mode_scripts AS script
    WHERE script.origin_run_id = ${runId} AND script.status = 'running')
  OR EXISTS (SELECT 1 FROM pending_approvals AS card
    WHERE card.run_id = ${runId} AND card.delivery_mode = 'deferred'
      AND card.status IN ${openDeferredCallStatusList}))`

export const runHoldsWorkSql = (sql: SqlClient.SqlClient, alias: string): Statement.Fragment => {
  const run = runColumns(sql, alias)
  return sql`(${run.status} IN ${activeRunStatusList} OR ${runOwnsLiveWork(sql, run.runId)})`
}

export const runLivenessSql = (
  sql: SqlClient.SqlClient,
  alias: string
): Statement.Statement<Row> => {
  const run = runColumns(sql, alias)
  return sql`(CASE
    WHEN ${runAuthorityState(sql, run.metadata, run.runId, run.sessionId)} != 'active'
      OR ${runPolicyRevoked(sql, run.metadata, run.sessionId, false)} THEN ${RUN_LIVENESS.revoked}
    WHEN ${run.status} IN ${activeRunStatusList} THEN ${RUN_LIVENESS.turn}
    WHEN ${runOwnsLiveWork(sql, run.runId)} THEN ${RUN_LIVENESS.background}
    ELSE ${RUN_LIVENESS.ended}
  END)`
}

export const runMayActSql = (sql: SqlClient.SqlClient, alias: string): Statement.Fragment =>
  sql`(${runLivenessSql(sql, alias)} IN ${sql.in(ACTING)})`

export const readRunLiveness = Effect.fn("RunLiveness.read")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql<{ readonly liveness: unknown }>`
    SELECT ${runLivenessSql(sql, "run")} AS liveness FROM chat_runs AS run
    WHERE run.run_id = ${runId}`
  if (rows[0] === undefined) return undefined
  return yield* Schema.decodeUnknownEffect(Schema.Literals(Object.values(RUN_LIVENESS)))(
    rows[0].liveness
  )
})
