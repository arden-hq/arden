import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

export const RUN_QUESTIONS_TABLE = `CREATE TABLE run_questions (
      question_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES chat_runs(run_id) ON DELETE RESTRICT,
      tool_call_id TEXT NOT NULL,
      content TEXT NOT NULL CHECK(json_valid(content)),
      resolution TEXT CHECK(resolution IS NULL OR json_valid(resolution)),
      closed_at TEXT,
      created_at TEXT NOT NULL,
      permission_offer_json TEXT
        CHECK(permission_offer_json IS NULL OR (json_valid(permission_offer_json) AND json_type(permission_offer_json) = 'object')),
      UNIQUE(run_id, tool_call_id)
    )`

export const RUN_QUESTIONS_INDEXES = [
  "CREATE INDEX idx_run_questions_run ON run_questions(run_id, created_at)",
  `CREATE INDEX idx_run_questions_created ON run_questions(created_at DESC, question_id DESC)`,
  `CREATE INDEX idx_run_questions_unsettled ON run_questions(created_at DESC, question_id DESC)
      WHERE resolution IS NULL AND closed_at IS NULL`,
  `CREATE INDEX idx_run_questions_permission_offer_session
      ON run_questions(json_extract(permission_offer_json, '$.session_id'), created_at DESC)
      WHERE permission_offer_json IS NOT NULL`
] as const

const RUN_QUESTIONS_TRIGGERS = [
  `CREATE TRIGGER question_answer_recorded AFTER UPDATE OF resolution ON run_questions
      WHEN OLD.resolution IS NULL AND NEW.resolution IS NOT NULL BEGIN
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id,
        kind, answer_kind, choice_id, choice_ids_json, occurred_at, recorded_at)
      VALUES (NEW.question_id, (SELECT session_id FROM chat_runs WHERE run_id = NEW.run_id),
        NEW.run_id, NEW.tool_call_id, 'answered',
        json_extract(NEW.resolution, '$.answer.kind'),
        CASE WHEN json_extract(NEW.resolution, '$.answer.kind') = 'choice'
          THEN json_extract(NEW.resolution, '$.answer.choice_id') ELSE NULL END,
        CASE WHEN json_extract(NEW.resolution, '$.answer.kind') = 'choices'
            AND json_array_length(NEW.resolution, '$.answer.choice_ids') BETWEEN 1 AND 6
          THEN json_extract(NEW.resolution, '$.answer.choice_ids') ELSE NULL END,
        json_extract(NEW.resolution, '$.resolved_at'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END`,
  `CREATE TRIGGER question_closure_recorded AFTER UPDATE OF closed_at ON run_questions
      WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL BEGIN
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id, kind, occurred_at, recorded_at)
      VALUES (NEW.question_id, (SELECT session_id FROM chat_runs WHERE run_id = NEW.run_id),
        NEW.run_id, NEW.tool_call_id, 'closed', NEW.closed_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END`,
  `CREATE TRIGGER question_decision_before_delete BEFORE DELETE ON run_questions BEGIN
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id,
        kind, answer_kind, choice_id, choice_ids_json, occurred_at, recorded_at)
      SELECT OLD.question_id, (SELECT session_id FROM chat_runs WHERE run_id = OLD.run_id),
        OLD.run_id, OLD.tool_call_id, 'baseline_answered',
        json_extract(OLD.resolution, '$.answer.kind'),
        CASE WHEN json_extract(OLD.resolution, '$.answer.kind') = 'choice'
          THEN json_extract(OLD.resolution, '$.answer.choice_id') ELSE NULL END,
        CASE WHEN json_extract(OLD.resolution, '$.answer.kind') = 'choices'
            AND json_array_length(OLD.resolution, '$.answer.choice_ids') BETWEEN 1 AND 6
          THEN json_extract(OLD.resolution, '$.answer.choice_ids') ELSE NULL END,
        json_extract(OLD.resolution, '$.resolved_at'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE OLD.resolution IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM question_decisions WHERE question_id = OLD.question_id
          AND kind IN ('answered', 'baseline_answered'));
      INSERT INTO question_decisions (question_id, session_id, run_id, tool_call_id, kind, occurred_at, recorded_at)
      SELECT OLD.question_id, (SELECT session_id FROM chat_runs WHERE run_id = OLD.run_id),
        OLD.run_id, OLD.tool_call_id, 'baseline_closed', OLD.closed_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE OLD.closed_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM question_decisions WHERE question_id = OLD.question_id
          AND kind IN ('closed', 'baseline_closed'));
    END`
] as const

const RUN_QUESTIONS_COLUMNS =
  "question_id, run_id, tool_call_id, content, resolution, closed_at, created_at, permission_offer_json"

const renamePreservingRefs = (database: DatabaseSync, from: string, to: string): void => {
  database.exec("PRAGMA legacy_alter_table = ON")
  try {
    database.exec(`ALTER TABLE ${from} RENAME TO ${to}`)
  } finally {
    database.exec("PRAGMA legacy_alter_table = OFF")
  }
}

const up = (database: DatabaseSync): void => {
  database.exec(`UPDATE run_questions
      SET closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE resolution IS NULL
        AND closed_at IS NULL
        AND permission_offer_json IS NOT NULL
        AND json_extract(permission_offer_json, '$.tool_name') = 'thread_bring_back';
    UPDATE permission_rules
      SET source_question_id = NULL
      WHERE source_question_id IN (
        SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL
      );
    DELETE FROM run_question_timers
      WHERE question_id IN (SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL);
    DELETE FROM space_task_holds
      WHERE question_id IN (SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL);
    DELETE FROM task_contract_proposals
      WHERE question_id IN (SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL);
    DELETE FROM delivery_incidents
      WHERE delivery_id IN (
        SELECT delivery_id FROM automation_deliveries
        WHERE json_valid(payload)
          AND (json_extract(payload, '$.kind') = 'thread'
            OR json_extract(payload, '$.questionId') IN (
              SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL
            ))
      );
    DELETE FROM automation_delivery_runs
      WHERE delivery_id IN (
        SELECT delivery_id FROM automation_deliveries
        WHERE json_valid(payload)
          AND (json_extract(payload, '$.kind') = 'thread'
            OR json_extract(payload, '$.questionId') IN (
              SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL
            ))
      );
    DELETE FROM automation_deliveries
      WHERE json_valid(payload)
        AND (json_extract(payload, '$.kind') = 'thread'
          OR json_extract(payload, '$.questionId') IN (
            SELECT question_id FROM run_questions WHERE focus_choice_json IS NOT NULL
          ));
    DELETE FROM journal_records
      WHERE stream_id = 'automation:events' AND event_type = 'focus_choice_changed';
    WITH RECURSIVE gone(rule_id) AS (
      SELECT rule_id FROM permission_rules
      WHERE subject_kind = 'tool' AND tool_name = 'thread_bring_back'
      UNION
      SELECT rule.rule_id FROM permission_rules AS rule JOIN gone ON rule.from_rule_id = gone.rule_id
    )
    DELETE FROM permission_rules WHERE rule_id IN (SELECT rule_id FROM gone);
    DROP INDEX IF EXISTS idx_run_questions_focus_space;
    DROP INDEX IF EXISTS idx_run_questions_focus_source;`)

  renamePreservingRefs(database, "run_questions", "run_questions_prior")
  database.exec(RUN_QUESTIONS_TABLE)
  database.exec(`INSERT INTO run_questions (${RUN_QUESTIONS_COLUMNS})
    SELECT ${RUN_QUESTIONS_COLUMNS}
    FROM run_questions_prior
    WHERE focus_choice_json IS NULL`)
  database.exec("DROP TABLE run_questions_prior")
  for (const statement of RUN_QUESTIONS_INDEXES) database.exec(statement)
  for (const statement of RUN_QUESTIONS_TRIGGERS) database.exec(statement)
}

export const retireFocusChoices: Migration = {
  version: 238,
  name: "retire_focus_choices",
  foreignKeys: {
    kind: "rebuilds",
    tables: ["run_questions", "automation_deliveries", "permission_rules"]
  },
  up
}
