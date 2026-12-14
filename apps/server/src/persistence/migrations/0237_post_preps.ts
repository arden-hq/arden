import type { Migration } from "./index.js"

export const POST_PREPS_TABLE = `CREATE TABLE post_preps (
  prep_id TEXT PRIMARY KEY,
  source_automation_id TEXT NOT NULL,
  source_run_id TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(space_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  context_note TEXT NOT NULL,
  item_ids_json TEXT NOT NULL CHECK(json_valid(item_ids_json)),
  thread_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'queued', 'delivered', 'skipped', 'failed')),
  attempt_id INTEGER,
  run_id TEXT,
  delivery_id TEXT REFERENCES automation_deliveries(delivery_id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  settled_at TEXT
)`

export const POST_PREPS_PENDING_INDEX = `CREATE INDEX idx_post_preps_pending
  ON post_preps(status, created_at, prep_id) WHERE status = 'pending'`

export const POST_PREPS_SPACE_INDEX = `CREATE INDEX idx_post_preps_space
  ON post_preps(space_id)`

export const POST_PREPS_SESSION_INDEX = `CREATE INDEX idx_post_preps_session
  ON post_preps(session_id)`

export const POST_PREPS_DELIVERY_INDEX = `CREATE INDEX idx_post_preps_delivery
  ON post_preps(delivery_id)`

export const POST_PREPS_ATTEMPT_INDEX = `CREATE UNIQUE INDEX idx_post_preps_attempt
  ON post_preps(attempt_id) WHERE attempt_id IS NOT NULL`

export const POST_PREPS_RUN_INDEX = `CREATE UNIQUE INDEX idx_post_preps_run
  ON post_preps(run_id) WHERE run_id IS NOT NULL`

export const POST_PREPS_ACTIVE_THREAD_INDEX = `CREATE INDEX idx_post_preps_active_thread
  ON post_preps(space_id, thread_key)
  WHERE status IN ('pending', 'queued') AND thread_key IS NOT NULL`

export const postPreps: Migration = {
  version: 237,
  name: "post_preps",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(POST_PREPS_TABLE)
    database.exec(POST_PREPS_PENDING_INDEX)
    database.exec(POST_PREPS_SPACE_INDEX)
    database.exec(POST_PREPS_SESSION_INDEX)
    database.exec(POST_PREPS_DELIVERY_INDEX)
    database.exec(POST_PREPS_ATTEMPT_INDEX)
    database.exec(POST_PREPS_RUN_INDEX)
    database.exec(POST_PREPS_ACTIVE_THREAD_INDEX)
    database.exec(`DELETE FROM space_task_holds
      WHERE item_id IN (
        SELECT item_id FROM space_tasks WHERE work_mode = 'prep' AND status IN ('open', 'deferred')
      )`)
    database.exec(`DELETE FROM automation_event_queue
      WHERE task_id IN (
        SELECT 'task:' || item_id FROM space_tasks
        WHERE work_mode = 'prep' AND status IN ('open', 'deferred')
      )`)
    database.exec(`UPDATE space_tasks
      SET status = 'cancelled', blocked = 0, waiting_on = NULL, next_attempt_at = NULL,
        completed_at = COALESCE(completed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE work_mode = 'prep' AND status IN ('open', 'deferred')`)
    database.exec(`UPDATE run_question_timers
      SET status = 'cancelled'
      WHERE status = 'pending'
        AND question_id IN (SELECT question_id FROM run_questions WHERE closed_at IS NOT NULL)`)
    database.exec(`UPDATE space_tasks SET work_mode = 'full' WHERE work_mode = 'prep'`)
  }
}
