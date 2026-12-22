import type { OperationalSchemaSection } from "../section.js"
import {
  SAVED_SCRIPTS_INDEX_SQL,
  SAVED_SCRIPTS_TABLE_SQL,
  SAVED_SCRIPT_REVISIONS_TABLE_SQL,
  SAVED_SCRIPT_STATE_TABLE_SQL
} from "../../migrations/0219_saved_scripts.js"
import {
  SCRIPT_CLOCK_READS_TABLE_SQL,
  SCRIPT_EVENTS_TABLE_SQL,
  SCRIPT_EVENTS_TOPIC_INDEX_SQL,
  SCRIPT_SEGMENTS_ACTIVE_INDEX_SQL,
  SCRIPT_SEGMENTS_SESSION_INDEX_SQL,
  SCRIPT_SEGMENTS_TABLE_SQL,
  SCRIPT_SESSION_KV_TABLE_SQL,
  SCRIPT_WAITS_DUE_INDEX_SQL,
  SCRIPT_WAITS_TABLE_SQL,
  SCRIPT_WAITS_TOPIC_INDEX_SQL
} from "../../migrations/0244_durable_waits.js"

import {
  SCRIPT_ORIGIN_RUN_COLUMN,
  SCRIPT_ORIGIN_CALL_COLUMN,
  SCRIPT_SCRATCH_SNAPSHOT_COLUMN,
  SCRIPT_SAVED_STATE_SNAPSHOT_COLUMN
} from "../../migrations/0245_script_replay_ownership.js"
import {
  SCRIPT_EVENTS_SESSION_COLUMN_SQL,
  SCRIPT_EVENTS_SESSION_INDEX_SQL
} from "../../migrations/0246_terminal_notices.js"
import {
  SCRIPT_CONTEXT_OPS_TABLE_SQL,
  SCRIPT_EVENTS_ACCESS_COLUMN_SQL,
  SCRIPT_WAITS_EVENT_ACCESS_COLUMN_SQL,
  SCRIPT_WAITS_REACH_COLUMN_SQL
} from "../../migrations/0247_script_access_and_steps.js"
import { SCRIPT_DECISIONS_TABLE_SQL } from "../../migrations/0249_script_decisions.js"
import {
  SCRIPT_VARIABLES_SESSION_INDEX_SQL,
  SCRIPT_VARIABLES_TABLE_SQL
} from "../../migrations/0250_script_variables.js"
import { SCRIPT_RUN_BUDGETS_TABLE_SQL } from "../../migrations/0251_script_run_budgets.js"

const codeModeScriptsTableSql = `CREATE TABLE code_mode_scripts (
      script_ref TEXT PRIMARY KEY CHECK(length(script_ref) BETWEEN 1 AND 512),
      origin_session_ref TEXT NOT NULL
        REFERENCES sessions(public_ref) ON DELETE CASCADE
        CHECK(length(origin_session_ref) BETWEEN 1 AND 512),
      origin_run_id TEXT NOT NULL CHECK(length(origin_run_id) BETWEEN 1 AND 512),
      origin_tool_call_id TEXT NOT NULL CHECK(length(origin_tool_call_id) BETWEEN 1 AND 512),
      profile_hash TEXT NOT NULL CHECK(length(profile_hash) BETWEEN 1 AND 512),
      status TEXT NOT NULL CHECK(status IN (
        'running', 'succeeded', 'failed', 'cancelled', 'needs_attention'
      )),
      version INTEGER NOT NULL CHECK(version >= 1),
      attempt INTEGER NOT NULL CHECK(attempt >= 1),
      auto_retries INTEGER NOT NULL DEFAULT 0 CHECK(auto_retries >= 0),
      error_json TEXT CHECK(error_json IS NULL OR (json_valid(error_json) AND json_type(error_json) = 'object')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT, progress_json TEXT
      CHECK(progress_json IS NULL OR (json_valid(progress_json) AND json_type(progress_json) = 'object')), saved_script_ref TEXT CHECK(saved_script_ref IS NULL OR length(saved_script_ref) BETWEEN 1 AND 80),
      UNIQUE(origin_run_id, origin_tool_call_id),
      CHECK(updated_at >= created_at),
      CHECK((status = 'running') = (ended_at IS NULL))
    )`

const codeModeScriptsIndexSql = `CREATE INDEX idx_code_mode_scripts_origin_session_status
      ON code_mode_scripts(origin_session_ref, status)`

export const scriptSchemaSection = {
  name: "scripts",
  storageDomain: "workflow",
  tables: [
    "code_mode_scripts",
    "saved_scripts",
    "saved_script_revisions",
    "saved_script_state",
    "script_segments",
    "script_clock_reads",
    "script_context_ops",
    "script_decisions",
    "script_run_budgets",
    "script_variables",
    "script_waits",
    "script_events",
    "script_session_kv"
  ],
  indexes: [
    "idx_code_mode_scripts_origin_session_status",
    "idx_saved_scripts_space_status",
    "idx_script_segments_active",
    "idx_script_segments_session",
    "idx_script_waits_due",
    "idx_script_waits_topic",
    "idx_script_events_topic",
    "idx_script_events_session",
    "idx_script_variables_session"
  ],
  triggers: [],
  statements: [
    codeModeScriptsTableSql,
    codeModeScriptsIndexSql,
    SAVED_SCRIPTS_TABLE_SQL,
    SAVED_SCRIPTS_INDEX_SQL,
    SAVED_SCRIPT_REVISIONS_TABLE_SQL,
    SAVED_SCRIPT_STATE_TABLE_SQL,
    SCRIPT_SEGMENTS_TABLE_SQL,
    SCRIPT_ORIGIN_RUN_COLUMN,
    SCRIPT_ORIGIN_CALL_COLUMN,
    SCRIPT_SCRATCH_SNAPSHOT_COLUMN,
    SCRIPT_SAVED_STATE_SNAPSHOT_COLUMN,
    SCRIPT_SEGMENTS_ACTIVE_INDEX_SQL,
    SCRIPT_SEGMENTS_SESSION_INDEX_SQL,
    SCRIPT_CLOCK_READS_TABLE_SQL,
    SCRIPT_WAITS_TABLE_SQL,
    SCRIPT_WAITS_DUE_INDEX_SQL,
    SCRIPT_WAITS_TOPIC_INDEX_SQL,
    SCRIPT_EVENTS_TABLE_SQL,
    SCRIPT_EVENTS_TOPIC_INDEX_SQL,
    SCRIPT_EVENTS_SESSION_COLUMN_SQL,
    SCRIPT_EVENTS_SESSION_INDEX_SQL,
    SCRIPT_EVENTS_ACCESS_COLUMN_SQL,
    SCRIPT_WAITS_REACH_COLUMN_SQL,
    SCRIPT_WAITS_EVENT_ACCESS_COLUMN_SQL,
    SCRIPT_CONTEXT_OPS_TABLE_SQL,
    SCRIPT_DECISIONS_TABLE_SQL,
    SCRIPT_RUN_BUDGETS_TABLE_SQL,
    SCRIPT_SESSION_KV_TABLE_SQL,
    SCRIPT_VARIABLES_TABLE_SQL,
    SCRIPT_VARIABLES_SESSION_INDEX_SQL
  ]
} as const satisfies OperationalSchemaSection
