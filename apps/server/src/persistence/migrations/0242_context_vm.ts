import type { Migration } from "./index.js"

const statements = [
  `CREATE TABLE session_context_vm (
      session_id TEXT NOT NULL PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
      mode TEXT CHECK(mode IS NULL OR mode IN ('epoch', 'immediate')),
      flush_requested INTEGER NOT NULL DEFAULT 0 CHECK(flush_requested IN (0, 1)),
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE session_context_pins (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      pin_id TEXT NOT NULL,
      ref TEXT NOT NULL,
      offset_chars INTEGER NOT NULL CHECK(offset_chars >= 0),
      limit_chars INTEGER NOT NULL CHECK(limit_chars > 0),
      label TEXT,
      content TEXT NOT NULL,
      approx_tokens INTEGER NOT NULL CHECK(approx_tokens > 0),
      pinned_at_generation INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (session_id, pin_id)
    )`,
  "CREATE UNIQUE INDEX idx_session_context_pins_slice ON session_context_pins(session_id, ref, offset_chars, limit_chars)",
  `CREATE TABLE session_context_tombstones (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      block_id TEXT NOT NULL,
      created_at_generation INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (session_id, block_id)
    )`,
  `CREATE TABLE session_context_collapses (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      collapse_id TEXT NOT NULL,
      block_ids_json TEXT NOT NULL CHECK(json_valid(block_ids_json)),
      summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 4000),
      created_at_generation INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (session_id, collapse_id)
    )`
]

export const contextVm: Migration = {
  version: 242,
  name: "context_vm",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    for (const statement of statements) database.exec(statement)
  }
}
