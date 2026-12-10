import { retireBackfill } from "./retire-backfill.js"

export const retireSpaceRevisionsBaselineV2 = retireBackfill({
  version: 238,
  backfill: "space_revisions_baseline_v2",
  remaining: `SELECT 1 FROM spaces AS entity
    WHERE NOT EXISTS (SELECT 1 FROM space_revisions WHERE space_id = entity.space_id)`
})
