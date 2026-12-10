import { retireBackfill } from "./retire-backfill.js"

export const retireChatUploadMessages = retireBackfill({
  version: 232,
  backfill: "chat_upload_messages",
  remaining: `SELECT 1 FROM session_messages AS m
    WHERE m.role IN ('user', 'interaction') AND instr(m.message_json, '/uploads/') > 0
      AND NOT EXISTS (SELECT 1 FROM data_backfills WHERE name = 'chat_upload_messages' AND finished_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM chat_upload_unlisted WHERE message_rowid = m.message_rowid)
      AND NOT EXISTS (SELECT 1 FROM chat_upload_refs WHERE message_rowid = m.message_rowid)`
})
