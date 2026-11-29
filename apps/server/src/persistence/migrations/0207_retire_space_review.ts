import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const usageDaily = `CREATE TABLE usage_daily (
      day TEXT NOT NULL CHECK(length(day) = 10),
      space_id TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT 'user' CHECK(origin IN ('user', 'automation')),
      session_type TEXT NOT NULL CHECK(session_type IN ('', 'chat', 'channel', 'agent')),
      model_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK(kind IN ('chat', 'chat_title', 'chat_triage', 'focus_offer', 'space_overview', 'space_instructions', 'automation_description', 'recipe_draft', 'capture', 'item_routing', 'helper_review', 'claim_check', 'compaction', 'automation_prefilter', 'composer_shortcut', 'run_activity')),
      total_tokens INTEGER NOT NULL DEFAULT 0 CHECK(total_tokens >= 0),
      output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
      cache_read_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_read_tokens >= 0),
      cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_write_tokens >= 0),
      runs INTEGER NOT NULL DEFAULT 0 CHECK(runs >= 0),
      cost REAL CHECK(cost IS NULL OR cost >= 0),
      PRIMARY KEY (day, space_id, origin, session_type, model_id, kind)
    )`

const runEndings = `CREATE TABLE run_endings (
      run_id TEXT PRIMARY KEY REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK(purpose IN ('chat', 'user_automation', 'system', 'task_execution')),
      status TEXT NOT NULL CHECK(status IN ('finished', 'blocked', 'failed', 'cancelled', 'silent', 'waiting')),
      detail TEXT,
      text TEXT NOT NULL,
      place TEXT,
      place_kind TEXT NOT NULL CHECK(place_kind IN ('own', 'chat', 'parent', 'sender', 'gone')),
      occurred_at TEXT NOT NULL,
      shown INTEGER NOT NULL CHECK(shown IN (0, 1)),
      decided INTEGER NOT NULL CHECK(decided IN (0, 1)),
      delivery_error TEXT
    )`

const up = (database: DatabaseSync): void => {
  database.exec(`DELETE FROM automation_event_queue WHERE task_id LIKE 'space:%';
    DELETE FROM automation_event_dedupe WHERE task_id LIKE 'space:%';
    DELETE FROM automation_count_state WHERE task_id LIKE 'space:%';
    DELETE FROM automation_idle_state WHERE task_id LIKE 'space:%';
    DELETE FROM scheduled_tasks WHERE purpose = 'space_review' OR task_id LIKE 'space:%';
    DELETE FROM automation_runs
      WHERE purpose = 'space_review'
        OR task_id LIKE 'space:%'
        OR outcome = 'skipped:space_review_gate';
    DELETE FROM run_endings WHERE purpose = 'space_review';
    DELETE FROM space_job_keys WHERE purpose = 'space_review';
    UPDATE sessions
      SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE origin_automation_id LIKE 'space:%' AND archived_at IS NULL;
    DROP TRIGGER IF EXISTS spaces_job_key;
    DROP TABLE IF EXISTS space_review_checkpoints;
    DROP TABLE IF EXISTS space_chat_links;
    DROP TABLE IF EXISTS space_review_settings;
    DROP TABLE IF EXISTS space_review_chats;`)

  database.exec("ALTER TABLE usage_daily RENAME TO usage_daily_prior")
  database.exec(usageDaily)
  database.exec(`INSERT INTO usage_daily (
      day, space_id, origin, session_type, model_id, kind,
      total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
    )
    SELECT day, space_id, origin, session_type, model_id, kind,
      total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
    FROM usage_daily_prior
    WHERE kind <> 'space_review_gate'`)
  database.exec("DROP TABLE usage_daily_prior")

  database.exec("ALTER TABLE run_endings RENAME TO run_endings_prior")
  database.exec(runEndings)
  database.exec(`INSERT INTO run_endings (
      run_id, purpose, status, detail, text, place, place_kind,
      occurred_at, shown, decided, delivery_error
    )
    SELECT run_id, purpose, status, detail, text, place, place_kind,
      occurred_at, shown, decided, delivery_error
    FROM run_endings_prior
    WHERE purpose <> 'space_review'`)
  database.exec("DROP TABLE run_endings_prior")
  database.exec("CREATE INDEX idx_run_endings_undecided ON run_endings(run_id) WHERE decided = 0")
  database.exec(`CREATE INDEX idx_run_endings_status_at
      ON run_endings(status, decided, julianday(occurred_at))`)
}

export const retireSpaceReview: Migration = {
  version: 207,
  name: "retire_space_review",
  foreignKeys: { kind: "enforced" },
  up
}
