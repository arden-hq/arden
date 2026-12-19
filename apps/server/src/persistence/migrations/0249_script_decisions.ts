import type { Migration } from "./index.js"

export const SCRIPT_DECISIONS_TABLE_SQL = `CREATE TABLE script_decisions (
      script_ref TEXT NOT NULL CHECK(length(script_ref) BETWEEN 1 AND 512),
      session_id TEXT NOT NULL CHECK(length(session_id) BETWEEN 1 AND 512),
      origin_run_id TEXT NOT NULL CHECK(length(origin_run_id) BETWEEN 1 AND 512),
      origin_tool_call_id TEXT NOT NULL CHECK(length(origin_tool_call_id) BETWEEN 1 AND 512),
      segment INTEGER NOT NULL DEFAULT 0 CHECK(segment >= 0),
      decision_key TEXT NOT NULL CHECK(length(decision_key) BETWEEN 1 AND 512),
      value_json TEXT NOT NULL CHECK(json_valid(value_json)),
      created_at TEXT NOT NULL,
      PRIMARY KEY (script_ref, session_id, origin_run_id, origin_tool_call_id, segment, decision_key)
    )`

export const scriptDecisions: Migration = {
  version: 249,
  name: "script_decisions",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SCRIPT_DECISIONS_TABLE_SQL)
  }
}
