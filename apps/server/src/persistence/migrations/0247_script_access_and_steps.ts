import type { Migration } from "./index.js"

export const SCRIPT_EVENTS_ACCESS_COLUMN_SQL = `ALTER TABLE script_events
      ADD COLUMN access_json TEXT CHECK(access_json IS NULL OR json_valid(access_json))`

export const SCRIPT_WAITS_REACH_COLUMN_SQL = `ALTER TABLE script_waits
      ADD COLUMN reach_json TEXT CHECK(reach_json IS NULL OR json_valid(reach_json))`

export const SCRIPT_WAITS_EVENT_ACCESS_COLUMN_SQL = `ALTER TABLE script_waits
      ADD COLUMN event_access_json TEXT
      CHECK(event_access_json IS NULL OR json_valid(event_access_json))`

export const SCRIPT_CONTEXT_OPS_TABLE_SQL = `CREATE TABLE script_context_ops (
      script_ref TEXT NOT NULL,
      segment INTEGER NOT NULL,
      seq INTEGER NOT NULL CHECK(seq >= 0),
      op TEXT NOT NULL CHECK(length(op) BETWEEN 1 AND 64),
      result_json TEXT NOT NULL CHECK(json_valid(result_json)),
      created_at TEXT NOT NULL,
      PRIMARY KEY (script_ref, segment, seq),
      FOREIGN KEY (script_ref, segment) REFERENCES script_segments(script_ref, segment)
        ON DELETE CASCADE
    )`

export const scriptAccessAndSteps: Migration = {
  version: 247,
  name: "script_access_and_steps",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SCRIPT_EVENTS_ACCESS_COLUMN_SQL)
    database.exec(SCRIPT_WAITS_REACH_COLUMN_SQL)
    database.exec(SCRIPT_WAITS_EVENT_ACCESS_COLUMN_SQL)
    database.exec(SCRIPT_CONTEXT_OPS_TABLE_SQL)
  }
}
