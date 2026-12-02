import type { Migration } from "./index.js"

export const SAVED_SCRIPTS_TABLE_SQL = `CREATE TABLE saved_scripts (
      slug TEXT PRIMARY KEY CHECK(length(slug) BETWEEN 1 AND 64),
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      description TEXT NOT NULL CHECK(length(description) BETWEEN 1 AND 500),
      tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) AND json_type(tags_json) = 'array'),
      inputs_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(inputs_json) AND json_type(inputs_json) = 'object'),
      allowed_tools_json TEXT CHECK(allowed_tools_json IS NULL OR (json_valid(allowed_tools_json) AND json_type(allowed_tools_json) = 'array')),
      active_version INTEGER NOT NULL CHECK(active_version >= 1),
      state_version INTEGER NOT NULL DEFAULT 0 CHECK(state_version >= 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
      run_count INTEGER NOT NULL DEFAULT 0 CHECK(run_count >= 0),
      failure_count INTEGER NOT NULL DEFAULT 0 CHECK(failure_count >= 0),
      last_run_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`

export const SAVED_SCRIPTS_INDEX_SQL = `CREATE INDEX idx_saved_scripts_space_status
      ON saved_scripts(space_id, status, updated_at DESC)`

export const SAVED_SCRIPT_REVISIONS_TABLE_SQL = `CREATE TABLE saved_script_revisions (
      slug TEXT NOT NULL REFERENCES saved_scripts(slug) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      code TEXT NOT NULL CHECK(length(code) BETWEEN 1 AND 80000),
      code_sha256 TEXT NOT NULL CHECK(length(code_sha256) = 64),
      allowed_tools_json TEXT CHECK(allowed_tools_json IS NULL OR (json_valid(allowed_tools_json) AND json_type(allowed_tools_json) = 'array')),
      notes TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (slug, version)
    )`

export const SAVED_SCRIPT_STATE_TABLE_SQL = `CREATE TABLE saved_script_state (
      slug TEXT NOT NULL REFERENCES saved_scripts(slug) ON DELETE CASCADE,
      state_key TEXT NOT NULL CHECK(length(state_key) BETWEEN 1 AND 256),
      value_json TEXT NOT NULL CHECK(json_valid(value_json)),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (slug, state_key)
    )`

export const savedScripts: Migration = {
  version: 219,
  name: "saved_scripts",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SAVED_SCRIPTS_TABLE_SQL)
    database.exec(SAVED_SCRIPTS_INDEX_SQL)
    database.exec(SAVED_SCRIPT_REVISIONS_TABLE_SQL)
    database.exec(SAVED_SCRIPT_STATE_TABLE_SQL)
    database.exec(
      `ALTER TABLE code_mode_scripts ADD COLUMN saved_script_ref TEXT CHECK(saved_script_ref IS NULL OR length(saved_script_ref) BETWEEN 1 AND 80)`
    )
  }
}
