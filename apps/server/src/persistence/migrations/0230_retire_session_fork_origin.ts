import { retireBackfill } from "./retire-backfill.js"

export const retireSessionForkOrigin = retireBackfill({
  version: 230,
  backfill: "session_fork_origin",
  remaining: `SELECT 1 FROM sessions
    WHERE CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object'
      AND json_type(metadata, '$.fork_of.source_session_id') = 'text'
      AND length(json_extract(metadata, '$.fork_of.source_session_id')) > 0
      AND json_type(metadata, '$.fork_of.through_sequence') = 'integer'
      AND CAST(json_extract(metadata, '$.fork_of.through_sequence') AS INTEGER) >= -1 ELSE 0 END`
})
