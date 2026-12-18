import type { OperationalSchemaSection } from "../section.js"

export const contextModelSchemaSection = {
  name: "context.model",
  storageDomain: "model_context",
  tables: [
    "run_sidecars",
    "chat_compactions",
    "session_context_vm",
    "session_context_pins",
    "session_context_tombstones",
    "session_context_collapses"
  ],
  indexes: [
    "idx_chat_compactions_session_boundary",
    "idx_run_sidecars_session",
    "idx_session_context_pins_slice"
  ],
  triggers: [],
  statements: [
    `CREATE TABLE run_sidecars (
      run_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      context_manifest_json TEXT NOT NULL DEFAULT '[]',
      source_refs_json TEXT NOT NULL DEFAULT '[]',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE chat_compactions (
      compaction_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      boundary_seq INTEGER NOT NULL,
      messages_before INTEGER NOT NULL,
      messages_after INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (session_id, compaction_id)
    )`,
    "CREATE INDEX idx_chat_compactions_session_boundary ON chat_compactions(session_id, boundary_seq)",
    "CREATE INDEX idx_run_sidecars_session ON run_sidecars(session_id)",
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
} as const satisfies OperationalSchemaSection
