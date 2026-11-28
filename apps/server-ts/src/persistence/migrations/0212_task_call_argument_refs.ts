import { quietRunSql } from "../schema/run-change.js"
import type { Migration } from "./index.js"

export const WORKER_ATTEMPT_STATE_TRIGGER = `CREATE TRIGGER worker_attempt_state
      AFTER UPDATE OF status ON chat_runs
      BEGIN
        UPDATE automation_runs
        SET status = CASE WHEN NEW.status IN ('pending', 'running', 'backgrounded') THEN 'running'
            WHEN NEW.status IN ('completed', 'cancelled', 'interrupted') THEN NEW.status
            ELSE 'failed' END,
          ended_at = NEW.ended_at,
          disposition = CASE WHEN NEW.status IN ('pending', 'running', 'backgrounded') THEN NULL
            WHEN NEW.status = 'completed' THEN CASE
              WHEN EXISTS (SELECT 1 FROM run_questions WHERE run_id = NEW.run_id AND resolution IS NULL AND closed_at IS NULL)
                THEN 'needs_you'
              WHEN ${quietRunSql("NEW.run_id", "NEW.metadata_json")} THEN 'no_change'
              ELSE 'completed' END
            ELSE 'failed' END,
          result = CASE WHEN NEW.status = 'completed' THEN COALESCE(
            json_extract(NEW.metadata_json, '$.terminal_result.text'),
            (SELECT json_extract(message_json, '$.content') FROM session_messages
              WHERE session_id = NEW.session_id AND message_id = NEW.assistant_message_id)
          ) ELSE NULL END,
          error = NEW.error_message
        WHERE chat_run_id = NEW.run_id AND task_id IS NULL;
        UPDATE automation_runs
        SET outcome = CASE WHEN status = 'running' THEN NULL
            WHEN status IN ('failed', 'cancelled', 'interrupted') THEN status
            WHEN disposition = 'needs_you' THEN 'needs_you'
            WHEN EXISTS (SELECT 1 FROM run_sidecars AS sidecar WHERE sidecar.run_id = automation_runs.chat_run_id
              AND json_extract(sidecar.evidence_json, '$.automation_outcome') IS NOT NULL) THEN 'blocked'
            WHEN disposition = 'no_change' THEN 'no_change'
            ELSE 'finished' END
        WHERE chat_run_id = NEW.run_id AND task_id IS NULL;
      END`

export const taskCallArgumentRefs: Migration = {
  version: 212,
  name: "task_call_argument_refs",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec("DROP TRIGGER worker_attempt_state")
    database.exec(WORKER_ATTEMPT_STATE_TRIGGER)
  }
}
