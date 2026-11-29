import type { Migration } from "./index.js"

export const retireStuckDeliveries: Migration = {
  version: 202,
  name: "retire_stuck_deliveries",
  foreignKeys: { kind: "enforced" },
  up: (database) =>
    database.exec(`UPDATE automation_deliveries
      SET status = 'discarded',
        next_attempt_at = NULL,
        payload = CASE
          WHEN payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.kind') IN ('result', 'answer', 'connection', 'thread', 'update')
            THEN json_set(payload, '$.settlement', json_object(
              'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
              'reason', 'delivery_failed',
              'mode', 'discarded'
            ))
          WHEN payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.kind') = 'post'
            THEN json_set(payload, '$.withdrawal', json_object(
              'at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
              'reason', 'undeliverable'
            ))
          ELSE payload
        END
      WHERE status = 'pending'
        AND COALESCE(json_extract(payload, '$.kind'), '') <> 'script_result'
        AND (
          attempt_count >= 20
          OR last_error LIKE '%Arrival destination or content changed%'
        )`)
}
