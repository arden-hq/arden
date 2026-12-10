import { retireBackfill } from "./retire-backfill.js"

export const retireSessionRevisionsBaselineV2 = retireBackfill({
  version: 239,
  backfill: "session_revisions_baseline_v2",
  remaining: `SELECT 1 FROM sessions AS entity
    WHERE NOT EXISTS (SELECT 1 FROM session_revisions WHERE session_id = entity.session_id)`
})
