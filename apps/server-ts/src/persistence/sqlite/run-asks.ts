import { Effect } from "effect"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { closeQuestionInTransaction } from "./question-settle.js"
import { openPendingApprovalSql } from "./status-sets.js"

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
