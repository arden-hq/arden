import { Clock, Effect } from "effect"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { iso } from "../../runtime/clock.js"

export const nextPendingAttemptAt = Effect.fn("Deliveries.nextPendingAttemptAt")(function* (
  sql: SqlClient.SqlClient,
  kind: Statement.Fragment
) {
  const now = iso(yield* Clock.currentTimeMillis)
  const [row] = yield* sql<{ readonly due: string | null }>`SELECT MIN(next_attempt_at) AS due
    FROM automation_deliveries
    WHERE status = 'pending' AND next_attempt_at > ${now} AND ${kind}`
  return row?.due == null ? undefined : Date.parse(row.due)
})
