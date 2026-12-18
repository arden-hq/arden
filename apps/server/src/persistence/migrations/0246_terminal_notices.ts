import type { Migration } from "./index.js"

export const TERMINAL_NOTICES_TABLE_SQL = `CREATE TABLE terminal_notices (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) BETWEEN 1 AND 512),
      terminal_id INTEGER NOT NULL CHECK(terminal_id >= 1),
      pid INTEGER CHECK(pid IS NULL OR pid >= 1),
      process_start TEXT,
      command TEXT NOT NULL CHECK(length(command) BETWEEN 1 AND 128000),
      approval_mode TEXT NOT NULL CHECK(length(approval_mode) BETWEEN 1 AND 64),
      state TEXT NOT NULL CHECK(state IN ('running', 'pending')),
      outcome TEXT CHECK(outcome IS NULL OR outcome IN ('completed', 'failed', 'cancelled')),
      content TEXT CHECK(content IS NULL OR length(content) >= 1),
      due_at_ms INTEGER CHECK(due_at_ms IS NULL OR due_at_ms >= 0),
      attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, terminal_id),
      UNIQUE (session_id, client_id),
      CHECK((state = 'pending') = (outcome IS NOT NULL)),
      CHECK((state = 'pending') = (content IS NOT NULL)),
      CHECK((state = 'pending') = (due_at_ms IS NOT NULL))
    ) WITHOUT ROWID`

export const TERMINAL_NOTICES_DUE_INDEX_SQL = `CREATE INDEX idx_terminal_notices_due
      ON terminal_notices(due_at_ms) WHERE state = 'pending'`

export const SCRIPT_EVENTS_SESSION_COLUMN_SQL = `ALTER TABLE script_events
      ADD COLUMN session_id TEXT REFERENCES sessions(session_id) ON DELETE CASCADE`

export const SCRIPT_EVENTS_SESSION_INDEX_SQL = `CREATE INDEX idx_script_events_session
      ON script_events(session_id, topic, seq)`

export const terminalNotices: Migration = {
  version: 246,
  name: "terminal_notices",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(TERMINAL_NOTICES_TABLE_SQL)
    database.exec(TERMINAL_NOTICES_DUE_INDEX_SQL)
    database.exec(SCRIPT_EVENTS_SESSION_COLUMN_SQL)
    database.exec(SCRIPT_EVENTS_SESSION_INDEX_SQL)
  }
}
