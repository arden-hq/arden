import { retireBackfills } from "./retire-backfill.js"

const STORED_RESULT_INLINE_BYTES = 16 * 1024

const NOT_FINISHED = (name: string): string =>
  `NOT EXISTS (SELECT 1 FROM data_backfills WHERE name = '${name}' AND finished_at IS NOT NULL)`

export const retireNov132026Backfills = retireBackfills({
  version: 239,
  name: "retire_nov13_2026_backfills",
  backfills: [
    {
      backfill: "key_message_copies",
      remaining: `SELECT 1 FROM chat_idempotency_keys
        WHERE ${NOT_FINISHED("key_message_copies")}
          AND message_json IS NOT NULL
          AND EXISTS (SELECT 1 FROM session_messages AS transcript
            WHERE transcript.session_id = chat_idempotency_keys.session_id
              AND transcript.message_id = chat_idempotency_keys.message_id)`
    },
    {
      backfill: "slim_tool_results",
      remaining: `SELECT 1 FROM tool_calls
        WHERE ${NOT_FINISHED("slim_tool_results")}
          AND octet_length(result_json) > ${STORED_RESULT_INLINE_BYTES}
          AND json_type(result_json, '$.stored_result') IS NULL`
    }
  ]
})
