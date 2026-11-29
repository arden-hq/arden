import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const hasColumn = (database: DatabaseSync, table: string, column: string): boolean =>
  database
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => row.name === column)

const up = (database: DatabaseSync): void => {
  database.exec("DROP TABLE IF EXISTS run_tells")
  database.exec("DROP INDEX IF EXISTS idx_entity_events_run")
  if (hasColumn(database, "entity_events", "run_id"))
    database.exec("ALTER TABLE entity_events DROP COLUMN run_id")
}

export const dropRunTellsAndEntityRunId: Migration = {
  version: 208,
  name: "drop_run_tells_and_entity_run_id",
  foreignKeys: { kind: "enforced" },
  up
}
