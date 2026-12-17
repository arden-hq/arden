import { retireBackfill } from "./retire-backfill.js"

export const retireMessageAuthors = retireBackfill({
  version: 241,
  backfill: "message_authors",
  remaining: `SELECT 1 FROM session_messages
    WHERE NOT EXISTS (
        SELECT 1 FROM data_backfills
        WHERE name = 'message_authors' AND finished_at IS NOT NULL
      )
      AND role = 'user'
      AND author IS NULL`
})
