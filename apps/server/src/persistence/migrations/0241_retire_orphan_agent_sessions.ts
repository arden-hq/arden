import { retireBackfill } from "./retire-backfill.js"

export const retireOrphanAgentSessions = retireBackfill({
  version: 241,
  backfill: "orphan_agent_sessions",
  remaining: `SELECT 1 FROM sessions
    WHERE session_type = 'agent' AND NOT EXISTS (
      SELECT 1 FROM sessions AS parent WHERE parent.session_id = sessions.parent_session_id)`
})
