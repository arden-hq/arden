import { retireBackfill } from "./retire-backfill.js"

export const retirePendingDecisionVisibilityV2 = retireBackfill({
  version: 231,
  backfill: "pending_decision_visibility_v2",
  remaining: `SELECT 1 FROM pending_approvals AS source
    WHERE source.status = 'pending'
      AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility AS v
        WHERE v.viewer_session_id = source.session_id
          AND v.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
          AND v.run_id = source.run_id AND v.tool_call_id = source.tool_call_id)
      AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility_unresolved AS u
        WHERE u.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
          AND u.run_id = source.run_id AND u.tool_call_id = source.tool_call_id)`
})
