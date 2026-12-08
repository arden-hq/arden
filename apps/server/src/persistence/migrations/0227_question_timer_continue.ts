import type { Migration } from "./index.js"

export const RUN_QUESTION_TIMERS_TABLE = `CREATE TABLE run_question_timers (
      question_id TEXT PRIMARY KEY REFERENCES run_questions(question_id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      seconds INTEGER NOT NULL CHECK(seconds > 0),
      fallback_choice_id TEXT CHECK(fallback_choice_id IS NULL OR length(trim(fallback_choice_id)) > 0),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'elapsed', 'cancelled'))
    )`

export const RUN_QUESTION_TIMERS_PENDING_INDEX =
  "CREATE INDEX idx_run_question_timers_pending ON run_question_timers(expires_at) WHERE status = 'pending'"

export const AUTOMATION_DELIVERIES_QUESTION_INDEX = `CREATE UNIQUE INDEX idx_automation_deliveries_question
      ON automation_deliveries(
        json_extract(payload, '$.questionId'),
        COALESCE(json_extract(payload, '$.timeout'), 0)
      )
      WHERE json_extract(payload, '$.kind') = 'answer'`

export const questionTimerContinue: Migration = {
  version: 227,
  name: "question_timer_continue",
  foreignKeys: { kind: "rebuilds", tables: ["run_question_timers"] },
  up: (database) => {
    database.exec("ALTER TABLE run_question_timers RENAME TO run_question_timers_prior")
    database.exec(RUN_QUESTION_TIMERS_TABLE)
    database.exec(
      `INSERT INTO run_question_timers (question_id, expires_at, seconds, fallback_choice_id, status)
       SELECT question_id, expires_at, seconds, fallback_choice_id, status FROM run_question_timers_prior`
    )
    database.exec("DROP TABLE run_question_timers_prior")
    database.exec(RUN_QUESTION_TIMERS_PENDING_INDEX)
    database.exec("DROP INDEX idx_automation_deliveries_question")
    database.exec(AUTOMATION_DELIVERIES_QUESTION_INDEX)
  }
}
