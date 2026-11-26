import { DECISION_ROUTE_SOURCE } from "@arden-hq/protocol/chat"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { APPROVAL_DELIVERY_MODE, APPROVAL_STATUS } from "./tool-rows.js"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import type { Backfill } from "./backfills/backfill.js"
import { decisionLineageSql } from "../schema/decision-visibility.js"

interface SourceRow {
  readonly rowid: number
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly delivery_mode: string
  readonly status: string
}

interface LineageRow {
  readonly session_type: string
  readonly edge_valid: number
}

const validLineage = Effect.fn("PendingDecisionVisibility.validLineage")(function* (
  sql: SqlClient.SqlClient,
  sourceSessionId: string
) {
  const rows = yield* sql.unsafe<LineageRow>(decisionLineageSql("?"), [sourceSessionId])
  return (
    rows.length > 0 &&
    rows.some((row) => row.session_type !== SESSION_TYPE.agent) &&
    rows.every((row) => row.edge_valid === 1)
  )
})

const parseCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0
  const raw = cursor.includes(":") ? cursor.slice(cursor.indexOf(":") + 1) : cursor
  const rowid = Number(raw)
  if (!Number.isSafeInteger(rowid) || rowid < 0)
    throw new Error(`Invalid decision visibility cursor ${cursor}`)
  return rowid
}

export const pendingDecisionVisibilityBackfill: Backfill = {
  name: "pending_decision_visibility_v2",
  landed: "2026-11-09",
  chunk: Effect.fn("PendingDecisionVisibility.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rowid = parseCursor(cursor)
    const rows = yield* sql<SourceRow>`SELECT rowid, run_id, session_id, tool_call_id,
        delivery_mode, status
      FROM pending_approvals WHERE status = 'pending' AND rowid > ${rowid}
      ORDER BY rowid LIMIT ${limit}`
    let converted = 0
    for (const source of rows) {
      if (source.status !== APPROVAL_STATUS.pending) continue
      const kind =
        source.delivery_mode === APPROVAL_DELIVERY_MODE.deferred
          ? DECISION_ROUTE_SOURCE.deferred
          : DECISION_ROUTE_SOURCE.run
      if (!(yield* validLineage(sql, source.session_id))) {
        yield* sql`INSERT OR IGNORE INTO pending_decision_visibility_unresolved (
          source_kind, run_id, tool_call_id)
          VALUES (${kind}, ${source.run_id}, ${source.tool_call_id})`
        continue
      }
      const existing = yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM pending_decision_visibility
        WHERE viewer_session_id = ${source.session_id}
          AND source_kind = ${kind} AND run_id = ${source.run_id}
          AND tool_call_id = ${source.tool_call_id} LIMIT 1`
      if (existing.length > 0) continue
      yield* sql`UPDATE pending_approvals SET status = status
        WHERE rowid = ${source.rowid} AND status = 'pending'`
      converted += 1
    }
    const last = rows.at(-1)
    if (last !== undefined) return { converted, next: `p:${last.rowid}` }
    return { converted, next: undefined }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM pending_approvals AS source
      WHERE source.status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility AS visibility
          WHERE visibility.viewer_session_id = source.session_id
            AND visibility.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
            AND visibility.run_id = source.run_id
            AND visibility.tool_call_id = source.tool_call_id)
        AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility_unresolved AS unresolved
          WHERE unresolved.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
            AND unresolved.run_id = source.run_id
            AND unresolved.tool_call_id = source.tool_call_id)`
    return rows[0]?.count ?? 0
  })
}
