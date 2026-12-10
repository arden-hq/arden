import { retireBackfill } from "./retire-backfill.js"

export const retireSpaceWords = retireBackfill({
  version: 242,
  backfill: "space_words",
  remaining: `SELECT 1
    WHERE NOT EXISTS (SELECT 1 FROM data_backfills WHERE name = 'space_words' AND finished_at IS NOT NULL)
      AND (
        EXISTS (SELECT 1 FROM tool_calls WHERE instr(tool_name, 'desk') > 0 OR instr(tool_name, 'Desk') > 0 OR instr(tool_name, 'DESK') > 0
          OR instr(arguments_json, 'desk') > 0 OR instr(arguments_json, 'Desk') > 0 OR instr(arguments_json, 'DESK') > 0
          OR instr(result_json, 'desk') > 0 OR instr(result_json, 'Desk') > 0 OR instr(result_json, 'DESK') > 0)
        OR EXISTS (SELECT 1 FROM session_messages WHERE instr(message_json, 'desk') > 0 OR instr(message_json, 'Desk') > 0 OR instr(message_json, 'DESK') > 0)
        OR EXISTS (SELECT 1 FROM chat_idempotency_keys WHERE instr(message_json, 'desk') > 0 OR instr(message_json, 'Desk') > 0 OR instr(message_json, 'DESK') > 0)
        OR EXISTS (SELECT 1 FROM run_model_usage WHERE instr(usage_json, 'desk') > 0 OR instr(usage_json, 'Desk') > 0 OR instr(usage_json, 'DESK') > 0)
        OR EXISTS (SELECT 1 FROM journal_records WHERE instr(event_type, 'desk') > 0 OR instr(event_type, 'Desk') > 0 OR instr(event_type, 'DESK') > 0
          OR instr(data_json, 'desk') > 0 OR instr(data_json, 'Desk') > 0 OR instr(data_json, 'DESK') > 0
          OR instr(attributes_json, 'desk') > 0 OR instr(attributes_json, 'Desk') > 0 OR instr(attributes_json, 'DESK') > 0)
      )`
})
