import { WORKER_ATTEMPT_STATE_TRIGGER } from "../../migrations/0228_quiet_run_event_precedence.js"
import {
  AUTOMATION_RUNS_IMMUTABLE_TRIGGER,
  AUTOMATION_RUNS_INDEXES,
  AUTOMATION_RUNS_TABLE,
  SCHEDULED_TASKS_INDEXES,
  SCHEDULED_TASKS_TABLE
} from "../../migrations/0221_retire_task_proposals.js"
import { AUTOMATION_DELIVERIES_QUESTION_INDEX } from "../../migrations/0227_question_timer_continue.js"
import {
  POST_PREPS_ACTIVE_THREAD_INDEX,
  POST_PREPS_ATTEMPT_INDEX,
  POST_PREPS_DELIVERY_INDEX,
  POST_PREPS_PENDING_INDEX,
  POST_PREPS_RUN_INDEX,
  POST_PREPS_SESSION_INDEX,
  POST_PREPS_SPACE_INDEX,
  POST_PREPS_TABLE
} from "../../migrations/0237_post_preps.js"
import { AUTOMATION_EVENT_HANDLERS_TABLE_SQL } from "../../migrations/0244_durable_waits.js"
import type { OperationalSchemaSection } from "../section.js"

export const automationSchemaSection = {
  name: "automation",
  storageDomain: "automation",
  tables: [
    "scheduled_tasks",
    "automation_instruction_revisions",
    "automation_instruction_candidates",
    "automation_runs",
    "automation_deliveries",
    "delivery_incidents",
    "automation_event_dedupe",
    "automation_event_queue",
    "automation_count_state",
    "automation_idle_state",
    "automation_trigger_cursor",
    "automation_delivery_runs",
    "post_preps",
    "automation_event_handlers"
  ],
  indexes: [
    "idx_scheduled_tasks_next_run",
    "idx_scheduled_tasks_enabled",
    "idx_scheduled_tasks_idempotency",
    "idx_scheduled_tasks_automation_ref",
    "idx_automation_instruction_revisions_task",
    "idx_automation_runs_task",
    "idx_automation_runs_status_task",
    "idx_automation_runs_ref",
    "idx_automation_runs_item",
    "idx_automation_runs_result",
    "idx_automation_runs_chat_run",
    "idx_automation_runs_chat_session",
    "idx_automation_deliveries_task",
    "idx_automation_deliveries_pending",
    "idx_automation_deliveries_question",
    "idx_delivery_incidents_created",
    "idx_automation_event_dedupe_seen_at",
    "idx_automation_event_queue_task_claimed_id",
    "idx_automation_count_state_updated_at",
    "idx_automation_runs_task_ended",
    "idx_automation_deliveries_session",
    "idx_automation_deliveries_paused",
    "idx_automation_deliveries_space_paused",
    "idx_automation_delivery_runs_delivery",
    "idx_automation_runs_no_outcome",
    "idx_automation_runs_started",
    "idx_automation_runs_occurrence",
    "idx_automation_runs_task_latest",
    "idx_automation_runs_status_started",
    "idx_automation_runs_counted_completed",
    "idx_automation_runs_task_day",
    "idx_post_preps_pending",
    "idx_post_preps_space",
    "idx_post_preps_session",
    "idx_post_preps_delivery",
    "idx_post_preps_attempt",
    "idx_post_preps_run",
    "idx_post_preps_active_thread"
  ],
  triggers: [
    "automation_instruction_revisions_immutable_update",
    "automation_instruction_revisions_immutable_delete",
    "automation_runs_immutable_context",
    "chat_runs_immutable_context",
    "worker_attempt_state",
    "automation_delivery_runs_ai",
    "automation_delivery_runs_au",
    "automation_job_closes_run_ad",
    "automation_job_closes_run_au"
  ],
  statements: [
    SCHEDULED_TASKS_TABLE,
    ...SCHEDULED_TASKS_INDEXES,
    `CREATE TABLE automation_instruction_revisions (
      revision_id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      instruction_json TEXT NOT NULL CHECK(json_valid(instruction_json)),
      instruction_hash TEXT NOT NULL CHECK(length(instruction_hash) = 64),
      prompt_author TEXT CHECK(prompt_author IN ('owner', 'agent')),
      source_run_id TEXT,
      source_tool_call_id TEXT,
      written_at TEXT NOT NULL,
      CHECK((source_run_id IS NULL) = (source_tool_call_id IS NULL))
    )`,
    "CREATE INDEX idx_automation_instruction_revisions_task ON automation_instruction_revisions(task_id, revision_id)",
    `CREATE TRIGGER automation_instruction_revisions_immutable_update
      BEFORE UPDATE ON automation_instruction_revisions
      BEGIN SELECT RAISE(ABORT, 'Automation instruction revisions are immutable'); END`,
    `CREATE TRIGGER automation_instruction_revisions_immutable_delete
      BEFORE DELETE ON automation_instruction_revisions
      BEGIN SELECT RAISE(ABORT, 'Automation instruction revisions are immutable'); END`,
    `CREATE TABLE automation_instruction_candidates (
      automation_ref TEXT PRIMARY KEY,
      call_rowid INTEGER NOT NULL,
      source_run_id TEXT NOT NULL,
      source_tool_call_id TEXT NOT NULL
    )`,
    AUTOMATION_RUNS_TABLE,
    ...AUTOMATION_RUNS_INDEXES,
    AUTOMATION_RUNS_IMMUTABLE_TRIGGER,
    `CREATE TRIGGER chat_runs_immutable_context
      BEFORE UPDATE OF metadata_json ON chat_runs
      WHEN (json_extract(OLD.metadata_json, '$.run_context') IS NOT NULL
        AND (json_remove(json_extract(NEW.metadata_json, '$.run_context'), '$.belongs_to')
            IS NOT json_remove(json_extract(OLD.metadata_json, '$.run_context'), '$.belongs_to')
          OR (json_type(OLD.metadata_json, '$.run_context.belongs_to') IS NOT NULL
            AND json_extract(NEW.metadata_json, '$.run_context.belongs_to')
              IS NOT json_extract(OLD.metadata_json, '$.run_context.belongs_to'))))
        OR (json_extract(OLD.metadata_json, '$.run_policy') IS NOT NULL
        AND json_extract(NEW.metadata_json, '$.run_policy') IS NOT json_extract(OLD.metadata_json, '$.run_policy'))
      BEGIN
        SELECT RAISE(ABORT, 'Run origin and Task binding are immutable');
      END`,
    WORKER_ATTEMPT_STATE_TRIGGER,
    `CREATE TABLE automation_deliveries (
      delivery_id TEXT PRIMARY KEY
        CHECK(length(delivery_id) = 64 AND delivery_id NOT GLOB '*[^0-9a-f]*'),
      task_id TEXT REFERENCES scheduled_tasks(task_id) ON DELETE SET NULL,
      delivered_at TEXT,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
      status TEXT NOT NULL DEFAULT 'delivered' CHECK(status IN ('pending', 'delivered', 'discarded')),
      created_at TEXT NOT NULL DEFAULT '',
      destinations TEXT NOT NULL
        CHECK(json_valid(destinations) AND json_type(destinations) = 'array')
    )`,
    `ALTER TABLE automation_deliveries ADD COLUMN
      attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0)`,
    "ALTER TABLE automation_deliveries ADD COLUMN next_attempt_at TEXT",
    "ALTER TABLE automation_deliveries ADD COLUMN last_error TEXT",
    AUTOMATION_DELIVERIES_QUESTION_INDEX,
    `CREATE INDEX idx_automation_deliveries_task
      ON automation_deliveries(task_id, delivered_at DESC, delivery_id)`,
    `CREATE INDEX idx_automation_deliveries_pending
      ON automation_deliveries(status, next_attempt_at, created_at, delivery_id)`,
    `CREATE TABLE delivery_incidents (
      incident_id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL UNIQUE
        REFERENCES automation_deliveries(delivery_id) ON DELETE CASCADE,
      code TEXT NOT NULL CHECK(code = 'delivery.unroutable'),
      summary TEXT NOT NULL,
      source_run_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_delivery_incidents_created
      ON delivery_incidents(created_at DESC, incident_id)`,
    `CREATE TABLE automation_event_dedupe (
      task_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      seen_at TEXT NOT NULL,
      PRIMARY KEY (task_id, event_key)
    )`,
    "CREATE INDEX idx_automation_event_dedupe_seen_at ON automation_event_dedupe(seen_at)",
    `CREATE TABLE automation_idle_state (
      task_id TEXT PRIMARY KEY REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
      latest_input_sequence INTEGER NOT NULL CHECK(latest_input_sequence > 0),
      latest_input_at TEXT NOT NULL,
      consumed_input_sequence INTEGER NOT NULL DEFAULT 0 CHECK(consumed_input_sequence >= 0),
      CHECK(consumed_input_sequence <= latest_input_sequence)
    )`,
    `CREATE TABLE automation_event_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      source TEXT NOT NULL
        CHECK(source IN ('scheduled', 'manual', 'event', 'idle', 'count', 'wake')),
      event_key TEXT NOT NULL,
      context TEXT NOT NULL,
      created_at TEXT NOT NULL,
      claimed_at TEXT,
      lease_expires_at TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      next_attempt_at TEXT
    )`,
    `ALTER TABLE automation_event_queue ADD COLUMN hold_started_at TEXT
      CHECK(hold_started_at IS NULL OR claimed_at IS NOT NULL)`,
    `CREATE INDEX idx_automation_event_queue_task_claimed_id
      ON automation_event_queue(task_id, claimed_at, id)`,
    `CREATE TABLE automation_count_state (
      task_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      through_sequence INTEGER CHECK(through_sequence IS NULL OR through_sequence >= 0),
      count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_id, session_id)
    )`,
    "CREATE INDEX idx_automation_count_state_updated_at ON automation_count_state(updated_at)",
    `CREATE TABLE automation_trigger_cursor (
      stream_id TEXT PRIMARY KEY,
      after_sequence INTEGER NOT NULL
    )`,
    "CREATE INDEX idx_automation_deliveries_session ON automation_deliveries(json_extract(payload, '$.sessionId')) WHERE json_extract(payload, '$.sessionId') IS NOT NULL",
    `CREATE TABLE automation_delivery_runs (
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      delivery_id TEXT NOT NULL REFERENCES automation_deliveries(delivery_id) ON DELETE CASCADE,
      PRIMARY KEY (run_id, delivery_id)
    ) WITHOUT ROWID`,
    `CREATE INDEX idx_automation_deliveries_paused ON automation_deliveries(task_id) WHERE json_extract(payload, '$.kind') = 'automation_paused'`,
    `CREATE INDEX idx_automation_deliveries_space_paused ON automation_deliveries(task_id) WHERE json_extract(payload, '$.kind') = 'automation_space_paused'`,
    `CREATE INDEX idx_automation_delivery_runs_delivery ON automation_delivery_runs(delivery_id)`,
    `CREATE TRIGGER automation_delivery_runs_ai
      AFTER INSERT ON automation_deliveries
      WHEN json_type(new.payload, '$.runIds') = 'array' BEGIN
        INSERT OR IGNORE INTO automation_delivery_runs(run_id, delivery_id)
          SELECT member.value, new.delivery_id FROM json_each(new.payload, '$.runIds') AS member
          WHERE member.type = 'text' AND length(member.value) > 0;
      END`,
    `CREATE TRIGGER automation_delivery_runs_au
      AFTER UPDATE OF payload ON automation_deliveries BEGIN
        DELETE FROM automation_delivery_runs WHERE delivery_id = new.delivery_id;
        INSERT OR IGNORE INTO automation_delivery_runs(run_id, delivery_id)
          SELECT member.value, new.delivery_id FROM json_each(new.payload, '$.runIds') AS member
          WHERE member.type = 'text' AND length(member.value) > 0;
      END`,
    `CREATE TRIGGER automation_job_closes_run_ad
      AFTER DELETE ON automation_event_queue
      WHEN json_extract(OLD.context, '$.automation_run_id') IS NOT NULL
      BEGIN
        UPDATE automation_runs
        SET status = 'interrupted', outcome = 'interrupted',
          ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          error = 'Its job ended before the run did'
        WHERE id = json_extract(OLD.context, '$.automation_run_id')
          AND task_id IS NOT NULL AND status = 'running';
        UPDATE scheduled_tasks SET job_held_since = NULL
        WHERE task_id = OLD.task_id AND job_held_since IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS queue
            WHERE queue.task_id = OLD.task_id AND queue.claimed_at IS NOT NULL);
      END`,
    `CREATE TRIGGER automation_job_closes_run_au
      AFTER UPDATE OF context ON automation_event_queue
      WHEN json_extract(OLD.context, '$.automation_run_id') IS NOT NULL
        AND json_extract(NEW.context, '$.automation_run_id')
          IS NOT json_extract(OLD.context, '$.automation_run_id')
      BEGIN
        UPDATE automation_runs
        SET status = 'interrupted', outcome = 'interrupted',
          ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          error = 'Its job ended before the run did'
        WHERE id = json_extract(OLD.context, '$.automation_run_id')
          AND task_id IS NOT NULL AND status = 'running';
        UPDATE scheduled_tasks SET job_held_since = NULL
        WHERE task_id = OLD.task_id AND job_held_since IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS queue
            WHERE queue.task_id = OLD.task_id AND queue.claimed_at IS NOT NULL);
      END`,
    POST_PREPS_TABLE,
    POST_PREPS_PENDING_INDEX,
    POST_PREPS_SPACE_INDEX,
    POST_PREPS_SESSION_INDEX,
    POST_PREPS_DELIVERY_INDEX,
    POST_PREPS_ATTEMPT_INDEX,
    POST_PREPS_RUN_INDEX,
    POST_PREPS_ACTIVE_THREAD_INDEX,
    AUTOMATION_EVENT_HANDLERS_TABLE_SQL
  ]
} as const satisfies OperationalSchemaSection
