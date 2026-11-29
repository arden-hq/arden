import type { DatabaseSync } from "node:sqlite"
import { Schema } from "effect"
import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"

import type { Migration } from "./index.js"

export const TRACE_TRIM_DUE_INSERT_TRIGGER = `CREATE TRIGGER trace_trim_due_run_ai
      AFTER INSERT ON chat_runs BEGIN
        DELETE FROM trace_trim_due WHERE session_id = new.session_id;
        INSERT INTO trace_trim_due(session_id, kind, run_id, ended_at)
          SELECT s.session_id, CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND json_type(s.metadata, '$.fork_origin') IS NOT NULL
            THEN 'fork'
        END, new.run_id, new.ended_at
          FROM sessions AS s
          WHERE s.session_id = new.session_id AND new.ended_at IS NOT NULL
            AND CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND json_type(s.metadata, '$.fork_origin') IS NOT NULL
            THEN 'fork'
        END IS NOT NULL
            AND COALESCE(json_extract(s.metadata, '$.agent_trace_retained_run_id'), '') <> new.run_id;
      END`

export const TRACE_TRIM_DUE_UPDATE_TRIGGER = `CREATE TRIGGER trace_trim_due_run_au
      AFTER UPDATE OF ended_at ON chat_runs WHEN old.ended_at IS NOT new.ended_at BEGIN
        DELETE FROM trace_trim_due WHERE session_id = new.session_id;
        INSERT INTO trace_trim_due(session_id, kind, run_id, ended_at)
          SELECT s.session_id, CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND json_type(s.metadata, '$.fork_origin') IS NOT NULL
            THEN 'fork'
        END, new.run_id, new.ended_at
          FROM sessions AS s
          WHERE s.session_id = new.session_id AND new.ended_at IS NOT NULL
            AND CASE
          WHEN s.session_type = 'agent' THEN 'agent'
          WHEN s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
            AND s.origin_automation_id IS NOT NULL
            AND json_type(s.metadata, '$.fork_origin') IS NOT NULL
            THEN 'fork'
        END IS NOT NULL
            AND COALESCE(json_extract(s.metadata, '$.agent_trace_retained_run_id'), '') <> new.run_id;
      END`

const parseObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)

const NO_MODEL = { modelId: null, reasoningEffort: null }

const RESTART_WORDS: ReadonlyArray<{ readonly table: string; readonly column: string }> = [
  { table: "chat_runs", column: "error_message" },
  { table: "chat_runs", column: "stop_reason" },
  { table: "automation_runs", column: "error" },
  { table: "automation_runs", column: "result" },
  { table: "scheduled_tasks", column: "last_result" },
  { table: "space_task_events", column: "summary" },
  { table: "space_task_events", column: "result_summary" },
  { table: "browser_procedure_jobs", column: "error" }
]

const roleOverrides = (settings: Record<string, unknown>): Record<string, unknown> | undefined => {
  const overrides = settings["roleOverrides"]
  if (typeof overrides !== "object" || overrides === null || !("workflow" in overrides))
    return undefined
  const legacy: Record<string, unknown> = { ...overrides }
  const workflow = legacy["workflow"] ?? NO_MODEL
  const stays =
    typeof workflow === "object" && workflow !== null && "modelId" in workflow
      ? workflow.modelId !== null
      : false
  return {
    background: stays ? workflow : (legacy["memory"] ?? NO_MODEL),
    helper: legacy["auxiliary"] ?? NO_MODEL
  }
}

const retireRoles = (database: DatabaseSync): void => {
  const row = database.prepare("SELECT settings_json AS text FROM model_settings").get()
  if (row === undefined || row.text === null) return
  const settings = parseObject(String(row.text))
  const next = roleOverrides(settings)
  if (next === undefined) return
  database
    .prepare("UPDATE model_settings SET settings_json = ?")
    .run(JSON.stringify({ ...settings, roleOverrides: next }))
}

export const retireReadTimeUpgraders: Migration = {
  version: 215,
  name: "retire_read_time_upgraders",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(`UPDATE spaces SET mark = json_set(mark,
        '$.colour', CASE WHEN json_extract(mark, '$.colour') IN ('white', 'black') THEN 'mono'
          ELSE json_extract(mark, '$.colour') END,
        '$.medium', CASE WHEN json_extract(mark, '$.medium') = 'ink' THEN 'pool'
          ELSE json_extract(mark, '$.medium') END)
      WHERE json_valid(mark)
        AND (json_extract(mark, '$.colour') IN ('white', 'black') OR json_extract(mark, '$.medium') = 'ink')`)
    retireRoles(database)
    database.exec("DROP TRIGGER trace_trim_due_run_ai")
    database.exec("DROP TRIGGER trace_trim_due_run_au")
    database.exec(TRACE_TRIM_DUE_INSERT_TRIGGER)
    database.exec(TRACE_TRIM_DUE_UPDATE_TRIGGER)
    for (const { table, column } of RESTART_WORDS)
      database
        .prepare(
          `UPDATE ${table} SET ${column} = ?
           WHERE trim(${column}) IN ('The assistant run was interrupted by a server restart.', 'interrupted by server restart')`
        )
        .run(RESTART_INTERRUPTION)
  }
}
