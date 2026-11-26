import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const ownerPresence = `CREATE TABLE owner_presence (
      client_id TEXT PRIMARY KEY,
      sequence INTEGER NOT NULL CHECK(sequence >= 0),
      last_seen_at TEXT,
      lease_until TEXT NOT NULL
    )`

const usageDaily = `CREATE TABLE usage_daily (
      day TEXT NOT NULL CHECK(length(day) = 10),
      space_id TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL DEFAULT 'user' CHECK(origin IN ('user', 'automation')),
      session_type TEXT NOT NULL CHECK(session_type IN ('', 'chat', 'channel', 'agent')),
      model_id TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK(kind IN ('chat', 'chat_title', 'chat_triage', 'focus_offer', 'space_overview', 'space_instructions', 'automation_description', 'recipe_draft', 'capture', 'item_routing', 'helper_review', 'claim_check', 'compaction', 'automation_prefilter', 'space_review_gate', 'composer_shortcut', 'run_activity')),
      total_tokens INTEGER NOT NULL DEFAULT 0 CHECK(total_tokens >= 0),
      output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
      cache_read_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_read_tokens >= 0),
      cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_write_tokens >= 0),
      runs INTEGER NOT NULL DEFAULT 0 CHECK(runs >= 0),
      cost REAL CHECK(cost IS NULL OR cost >= 0),
      PRIMARY KEY (day, space_id, origin, session_type, model_id, kind)
    )`

const up = (database: DatabaseSync): void => {
  const retired = database
    .prepare(
      "SELECT task_id FROM scheduled_tasks WHERE handler = 'home_letter' OR task_id = 'builtin-home-letter'"
    )
    .all()
  for (const row of retired) {
    const automationId = String(row.task_id)
    for (const table of [
      "automation_event_queue",
      "automation_event_dedupe",
      "automation_count_state",
      "automation_idle_state"
    ])
      database.prepare(`DELETE FROM ${table} WHERE task_id = ?`).run(automationId)
    database
      .prepare(
        `UPDATE sessions SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE origin_automation_id = ? AND session_type = 'channel' AND archived_at IS NULL`
      )
      .run(automationId)
    database.prepare("DELETE FROM scheduled_tasks WHERE task_id = ?").run(automationId)
  }
  database.exec(
    "DELETE FROM automation_runs WHERE handler = 'home_letter' OR task_id = 'builtin-home-letter'"
  )
  database.exec(`DROP TABLE home_letter;
    DROP TABLE home_letters;
    DROP TABLE letter_subjects;`)

  database.exec(ownerPresence)
  database.exec(`INSERT INTO owner_presence (client_id, sequence, last_seen_at, lease_until)
    SELECT client_id, sequence, last_seen_at, lease_until FROM home_presence`)
  database.exec("DROP TABLE home_presence")
  database.exec("CREATE INDEX idx_owner_presence_lease ON owner_presence(lease_until)")

  database.exec("ALTER TABLE usage_daily RENAME TO usage_daily_prior")
  database.exec(usageDaily)
  database.exec(`INSERT INTO usage_daily (
      day, space_id, origin, session_type, model_id, kind,
      total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
    )
    SELECT day, space_id, origin, session_type, model_id, kind,
      total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
    FROM usage_daily_prior
    WHERE kind <> 'letter_subject'`)
  database.exec("DROP TABLE usage_daily_prior")
}

export const retireHomeLetter: Migration = {
  version: 202,
  name: "retire_home_letter",
  foreignKeys: { kind: "enforced" },
  up
}
