import type { Migration } from "./index.js"

export const SCRIPT_ORIGIN_RUN_COLUMN = "ALTER TABLE script_segments ADD COLUMN origin_run_id TEXT"
export const SCRIPT_ORIGIN_CALL_COLUMN =
  "ALTER TABLE script_segments ADD COLUMN origin_tool_call_id TEXT"
export const SCRIPT_SCRATCH_SNAPSHOT_COLUMN = `ALTER TABLE script_segments ADD COLUMN scratch_json TEXT
  CHECK(scratch_json IS NULL OR (json_valid(scratch_json) AND json_type(scratch_json) = 'object'))`

export const SCRIPT_SAVED_STATE_SNAPSHOT_COLUMN = `ALTER TABLE script_segments ADD COLUMN saved_state_json TEXT
  CHECK(saved_state_json IS NULL OR (json_valid(saved_state_json) AND json_type(saved_state_json) = 'object'))`

export const scriptReplayOwnership: Migration = {
  version: 245,
  name: "script_replay_ownership",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SCRIPT_ORIGIN_RUN_COLUMN)
    database.exec(SCRIPT_ORIGIN_CALL_COLUMN)
    database.exec(SCRIPT_SCRATCH_SNAPSHOT_COLUMN)
    database.exec(SCRIPT_SAVED_STATE_SNAPSHOT_COLUMN)
  }
}
