import type { Migration } from "./index.js"

export const CONNECTION_CURSORS_LAST_FETCHED_AT_COLUMN =
  "ALTER TABLE connection_cursors ADD COLUMN last_fetched_at TEXT"

export const CONNECTION_CURSORS_LAST_ERROR_COLUMN = `ALTER TABLE connection_cursors ADD COLUMN last_error TEXT
  CHECK(last_error IS NULL OR length(last_error) <= 500)`

export const CONNECTION_CURSORS_LAST_ERROR_KIND_COLUMN = `ALTER TABLE connection_cursors ADD COLUMN last_error_kind TEXT
  CHECK(last_error_kind IS NULL OR last_error_kind IN ('auth', 'permission', 'rate_limit', 'network', 'timeout', 'parse', 'unavailable'))`

export const CONNECTION_CURSORS_CONSECUTIVE_FAILURES_COLUMN = `ALTER TABLE connection_cursors ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0
  CHECK(consecutive_failures >= 0)`

export const CONNECTION_CURSORS_NEXT_POLL_AT_COLUMN =
  "ALTER TABLE connection_cursors ADD COLUMN next_poll_at TEXT"

export const CONNECTION_CURSORS_NEEDS_BASELINE_COLUMN = `ALTER TABLE connection_cursors ADD COLUMN needs_baseline INTEGER NOT NULL DEFAULT 0
  CHECK(needs_baseline IN (0, 1))`

export const SIGNAL_EVENT_SWITCHES_TABLE = `CREATE TABLE signal_event_switches (
      event_type TEXT NOT NULL CHECK(length(event_type) BETWEEN 1 AND 64),
      account TEXT NOT NULL DEFAULT '*' CHECK(length(account) BETWEEN 1 AND 256),
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (event_type, account)
    )`

export const signalControlsAndHealth: Migration = {
  version: 225,
  name: "signal_controls_and_health",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(CONNECTION_CURSORS_LAST_FETCHED_AT_COLUMN)
    database.exec(CONNECTION_CURSORS_LAST_ERROR_COLUMN)
    database.exec(CONNECTION_CURSORS_LAST_ERROR_KIND_COLUMN)
    database.exec(CONNECTION_CURSORS_CONSECUTIVE_FAILURES_COLUMN)
    database.exec(CONNECTION_CURSORS_NEXT_POLL_AT_COLUMN)
    database.exec(CONNECTION_CURSORS_NEEDS_BASELINE_COLUMN)
    database.exec(
      "UPDATE connection_cursors SET last_fetched_at = polled_at WHERE last_fetched_at IS NULL"
    )
    database.exec(SIGNAL_EVENT_SWITCHES_TABLE)
  }
}
