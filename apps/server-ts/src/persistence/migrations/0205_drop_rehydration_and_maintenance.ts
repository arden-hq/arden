import type { Migration } from "./index.js"

export const dropRehydrationAndMaintenance: Migration = {
  version: 205,
  name: "drop_rehydration_and_maintenance",
  foreignKeys: { kind: "enforced" },
  up: (database) =>
    database.exec(`ALTER TABLE chat_compactions DROP COLUMN rehydration_state;
      DELETE FROM scheduled_tasks WHERE task_id = 'builtin-memory-storage-maintenance';`)
}
