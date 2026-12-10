import { retireBackfill } from "./retire-backfill.js"

export const retireMessageTurnIds = retireBackfill({
  version: 234,
  backfill: "message_turn_ids",
  remaining: `SELECT 1 FROM session_messages AS m
    WHERE NOT EXISTS (SELECT 1 FROM message_turns AS mt WHERE mt.message_rowid = m.message_rowid)`
})
