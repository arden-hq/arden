import type { Migration } from "./index.js"

export const SCRIPT_VARIABLES_TABLE_SQL = `CREATE TABLE script_variables (
      script_ref TEXT PRIMARY KEY CHECK(length(script_ref) BETWEEN 1 AND 512),
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      origin_run_id TEXT NOT NULL CHECK(length(origin_run_id) BETWEEN 1 AND 512),
      origin_tool_call_id TEXT NOT NULL CHECK(length(origin_tool_call_id) BETWEEN 1 AND 512),
      variables_json TEXT NOT NULL
        CHECK(json_valid(variables_json) AND json_type(variables_json) = 'object'),
      created_at TEXT NOT NULL
    )`

export const SCRIPT_VARIABLES_SESSION_INDEX_SQL =
  "CREATE INDEX idx_script_variables_session ON script_variables(session_id)"

export const scriptVariables: Migration = {
  version: 250,
  name: "script_variables",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SCRIPT_VARIABLES_TABLE_SQL)
    database.exec(SCRIPT_VARIABLES_SESSION_INDEX_SQL)
  }
}
