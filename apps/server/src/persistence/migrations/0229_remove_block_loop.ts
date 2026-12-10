import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const hasColumn = (database: DatabaseSync, table: string, column: string): boolean =>
  database
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => row.name === column)

const up = (database: DatabaseSync): void => {
  database.exec(`UPDATE space_tasks
    SET next_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE status = 'open'
      AND blocked = 1
      AND waiting_on = 'external'
      AND next_attempt_at IS NULL
      AND (
        SELECT event.event_type FROM space_task_events AS event
        WHERE event.item_id = space_tasks.item_id
        ORDER BY event.event_id DESC LIMIT 1
      ) = 'block_loop'`)
  database.exec("DELETE FROM space_task_events WHERE event_type = 'block_loop'")
  if (hasColumn(database, "space_tasks", "block_count"))
    database.exec("ALTER TABLE space_tasks DROP COLUMN block_count")
  if (hasColumn(database, "space_tasks", "last_block_reason"))
    database.exec("ALTER TABLE space_tasks DROP COLUMN last_block_reason")
}

export const removeBlockLoop: Migration = {
  version: 229,
  name: "remove_block_loop",
  foreignKeys: { kind: "enforced" },
  up
}
