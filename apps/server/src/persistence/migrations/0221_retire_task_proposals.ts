import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

export const SCHEDULED_TASKS_TABLE = `CREATE TABLE scheduled_tasks (
      task_id TEXT PRIMARY KEY,
      automation_ref TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      description TEXT,
      description_source TEXT CHECK (description_source IN ('manual', 'generated') OR description_source IS NULL),
      prompt TEXT NOT NULL,
      model TEXT,
      context_mode TEXT NOT NULL DEFAULT 'continue' CHECK(context_mode IN ('fresh', 'continue', 'fork')),
      triggers TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_run_at TEXT,
      next_run_at TEXT,
      last_result TEXT,
      job_held_since TEXT,
      auto_approve INTEGER NOT NULL DEFAULT 0,
      handler TEXT,
      builtin INTEGER NOT NULL DEFAULT 0,
      cooldown_minutes INTEGER,
      thread_id TEXT,
      idempotency_key TEXT,
      idempotency_scope TEXT,
      tool_scope TEXT NOT NULL DEFAULT 'read_only'
        CHECK(tool_scope IN ('read_only', 'reports', 'browser', 'all', 'space', 'memory_capture', 'chat_summary')),
      triggers_source TEXT,
      purpose TEXT NOT NULL DEFAULT 'user_automation' CHECK(purpose IN ('user_automation', 'task_execution', 'system')),
      owner_space_id TEXT,
      owner_task_id TEXT,
      followup_generation INTEGER NOT NULL DEFAULT 0,
      trigger_last_id INTEGER NOT NULL DEFAULT 0 CHECK(trigger_last_id >= 0),
      prompt_author TEXT CHECK(prompt_author IN ('owner', 'agent')),
      instruction_revision_id INTEGER,
      paused_at TEXT,
      failed_runs INTEGER NOT NULL DEFAULT 0,
      failed_item TEXT,
      failed_attempt INTEGER,
      auto_resume_at TEXT,
      auto_resumes INTEGER NOT NULL DEFAULT 0,
      CHECK(purpose != 'user_automation' OR (thread_id IS NOT NULL AND context_mode IN ('fresh', 'continue'))),
      CHECK (
        (purpose = 'user_automation' AND owner_space_id IS NULL AND owner_task_id IS NULL) OR
        (purpose = 'task_execution' AND owner_task_id IS NOT NULL) OR
        (purpose = 'system' AND owner_space_id IS NULL AND owner_task_id IS NULL)
      )
    )`

export const SCHEDULED_TASKS_INDEXES = [
  "CREATE INDEX idx_scheduled_tasks_next_run ON scheduled_tasks(next_run_at)",
  "CREATE INDEX idx_scheduled_tasks_enabled ON scheduled_tasks(enabled)",
  `CREATE INDEX idx_scheduled_tasks_idempotency
      ON scheduled_tasks(idempotency_scope, idempotency_key)
      WHERE idempotency_key IS NOT NULL`,
  "CREATE UNIQUE INDEX idx_scheduled_tasks_automation_ref ON scheduled_tasks(automation_ref)"
] as const

export const AUTOMATION_CONFIG_REVISIONS_TRIGGERS = [
  `CREATE TRIGGER automation_configuration_revisions_insert AFTER INSERT ON scheduled_tasks WHEN NEW.purpose = 'user_automation' AND NEW.builtin = 0
      BEGIN
        INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at) SELECT NEW.task_id, COALESCE((SELECT MAX(version) FROM automation_configuration_revisions WHERE task_id = NEW.task_id), 0) + 1, 'created', json_object('name', NEW.name, 'description', NEW.description, 'description_source', NEW.description_source, 'enabled', NEW.enabled, 'auto_approve', NEW.auto_approve, 'tool_scope', NEW.tool_scope, 'purpose', NEW.purpose, 'owner_space_id', NEW.owner_space_id, 'owner_task_id', NEW.owner_task_id, 'instruction_revision_id', NEW.instruction_revision_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER automation_configuration_revisions_update BEFORE UPDATE OF name, description, description_source, enabled, auto_approve, tool_scope, purpose, owner_space_id, owner_task_id, instruction_revision_id ON scheduled_tasks
      WHEN (NEW.purpose = 'user_automation' AND NEW.builtin = 0) AND json_object('name', OLD.name, 'description', OLD.description, 'description_source', OLD.description_source, 'enabled', OLD.enabled, 'auto_approve', OLD.auto_approve, 'tool_scope', OLD.tool_scope, 'purpose', OLD.purpose, 'owner_space_id', OLD.owner_space_id, 'owner_task_id', OLD.owner_task_id, 'instruction_revision_id', OLD.instruction_revision_id) IS NOT json_object('name', NEW.name, 'description', NEW.description, 'description_source', NEW.description_source, 'enabled', NEW.enabled, 'auto_approve', NEW.auto_approve, 'tool_scope', NEW.tool_scope, 'purpose', NEW.purpose, 'owner_space_id', NEW.owner_space_id, 'owner_task_id', NEW.owner_task_id, 'instruction_revision_id', NEW.instruction_revision_id)
      BEGIN
        INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at) SELECT OLD.task_id, COALESCE((SELECT MAX(version) FROM automation_configuration_revisions WHERE task_id = OLD.task_id), 0) + 1, 'baseline', json_object('name', OLD.name, 'description', OLD.description, 'description_source', OLD.description_source, 'enabled', OLD.enabled, 'auto_approve', OLD.auto_approve, 'tool_scope', OLD.tool_scope, 'purpose', OLD.purpose, 'owner_space_id', OLD.owner_space_id, 'owner_task_id', OLD.owner_task_id, 'instruction_revision_id', OLD.instruction_revision_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM automation_configuration_revisions WHERE task_id = OLD.task_id);
        INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at) SELECT NEW.task_id, COALESCE((SELECT MAX(version) FROM automation_configuration_revisions WHERE task_id = NEW.task_id), 0) + 1, 'changed', json_object('name', NEW.name, 'description', NEW.description, 'description_source', NEW.description_source, 'enabled', NEW.enabled, 'auto_approve', NEW.auto_approve, 'tool_scope', NEW.tool_scope, 'purpose', NEW.purpose, 'owner_space_id', NEW.owner_space_id, 'owner_task_id', NEW.owner_task_id, 'instruction_revision_id', NEW.instruction_revision_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`
] as const

export const AUTOMATION_RUNS_TABLE = `CREATE TABLE automation_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT,
      automation_ref TEXT,
      origin TEXT NOT NULL DEFAULT '{"kind":"unrecorded"}' CHECK(json_valid(origin)),
      item_id TEXT,
      task_generation INTEGER,
      purpose TEXT CHECK(purpose IS NULL OR purpose IN ('user_automation', 'task_execution', 'system')),
      handler TEXT,
      context_mode TEXT NOT NULL DEFAULT 'continue' CHECK(context_mode IN ('fresh', 'continue', 'fork')),
      trigger_json TEXT CHECK(trigger_json IS NULL OR json_valid(trigger_json)),
      input_json TEXT CHECK(input_json IS NULL OR json_valid(input_json)),
      claim_count INTEGER NOT NULL DEFAULT 0 CHECK(claim_count >= 0),
      disposition TEXT CHECK(disposition IS NULL OR disposition IN ('completed', 'no_change', 'needs_you', 'skipped_no_input', 'superseded', 'failed')),
      chat_run_id TEXT,
      chat_session_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK(status IN ('running', 'completed', 'failed', 'cancelled', 'interrupted')),
      result TEXT,
      error TEXT,
      followup_json TEXT CHECK(followup_json IS NULL OR json_valid(followup_json)),
      skip_json TEXT CHECK(skip_json IS NULL OR json_valid(skip_json)),
      outcome TEXT CHECK(outcome IS NULL OR outcome IN (
        'finished', 'no_change', 'needs_you', 'blocked', 'failed', 'interrupted', 'cancelled',
        'superseded', 'skipped:prefilter')),
      instruction_revision_id INTEGER,
      CHECK((item_id IS NULL AND task_generation IS NULL) OR
        (item_id IS NOT NULL AND task_generation IS NOT NULL AND task_generation >= 0))
    )`

export const AUTOMATION_RUNS_INDEXES = [
  "CREATE INDEX idx_automation_runs_task ON automation_runs(task_id, started_at)",
  `CREATE INDEX idx_automation_runs_status_task
      ON automation_runs(status, task_id, started_at)`,
  "CREATE INDEX idx_automation_runs_ref ON automation_runs(automation_ref, started_at)",
  "CREATE INDEX idx_automation_runs_item ON automation_runs(item_id, id DESC)",
  `CREATE INDEX idx_automation_runs_result ON automation_runs(item_id, ended_at DESC, id DESC)
      WHERE ended_at IS NOT NULL AND length(trim(result)) > 0`,
  "CREATE UNIQUE INDEX idx_automation_runs_chat_run ON automation_runs(chat_run_id) WHERE chat_run_id IS NOT NULL",
  "CREATE INDEX idx_automation_runs_chat_session ON automation_runs(chat_session_id)",
  "CREATE INDEX idx_automation_runs_task_ended ON automation_runs(task_id, ended_at DESC) WHERE ended_at IS NOT NULL",
  `CREATE INDEX idx_automation_runs_no_outcome ON automation_runs(id) WHERE outcome IS NULL`,
  `CREATE INDEX idx_automation_runs_started ON automation_runs(started_at)`,
  `CREATE INDEX idx_automation_runs_occurrence ON automation_runs(json_extract(origin, '$.occurrence_id')) WHERE task_id IS NOT NULL`,
  "CREATE INDEX idx_automation_runs_task_latest ON automation_runs(task_id, id DESC)",
  `CREATE INDEX idx_automation_runs_status_started
      ON automation_runs(status, julianday(started_at))`,
  `CREATE INDEX idx_automation_runs_counted_completed
      ON automation_runs(task_id, julianday(started_at))
      WHERE status = 'completed' AND (CASE WHEN outcome IS NULL
        THEN skip_json IS NULL AND disposition IS NOT 'superseded'
        ELSE outcome <> 'superseded' AND outcome NOT GLOB 'skipped:*' END)`,
  `CREATE INDEX idx_automation_runs_task_day ON automation_runs(task_id, date(started_at))`
] as const

export const AUTOMATION_RUNS_IMMUTABLE_TRIGGER = `CREATE TRIGGER automation_runs_immutable_context
      BEFORE UPDATE OF origin, item_id, task_generation, purpose, handler, context_mode,
        trigger_json, input_json, instruction_revision_id ON automation_runs
      WHEN NEW.origin IS NOT OLD.origin OR NEW.item_id IS NOT OLD.item_id
        OR NEW.task_generation IS NOT OLD.task_generation
        OR NEW.purpose IS NOT OLD.purpose OR NEW.handler IS NOT OLD.handler
        OR NEW.context_mode IS NOT OLD.context_mode
        OR NEW.trigger_json IS NOT OLD.trigger_json
        OR NEW.instruction_revision_id IS NOT OLD.instruction_revision_id
        OR (OLD.input_json IS NOT NULL AND NEW.input_json IS NOT OLD.input_json)
      BEGIN
        SELECT RAISE(ABORT, 'Run origin and Task binding are immutable');
      END`

export const TASK_JOB_KEYS_TABLE = `CREATE TABLE space_job_keys (
      automation_id TEXT PRIMARY KEY CHECK(length(automation_id) > 0),
      purpose TEXT NOT NULL CHECK(purpose = 'task_execution'),
      item_id TEXT NOT NULL
    )`

const SCHEDULED_TASKS_COLUMNS = `task_id, automation_ref, name, description, description_source, prompt, model,
  context_mode, triggers, enabled, created_at, last_run_at, next_run_at, last_result,
  job_held_since, auto_approve, handler, builtin, cooldown_minutes, thread_id,
  idempotency_key, idempotency_scope, tool_scope, triggers_source, purpose,
  owner_space_id, owner_task_id, followup_generation, trigger_last_id, prompt_author,
  instruction_revision_id, paused_at, failed_runs, failed_item, failed_attempt,
  auto_resume_at, auto_resumes`

const AUTOMATION_RUNS_COLUMNS = `id, task_id, automation_ref, origin, item_id, task_generation, purpose,
  handler, context_mode, trigger_json, input_json, claim_count, disposition,
  chat_run_id, chat_session_id, started_at, ended_at, status, result, error,
  followup_json, skip_json, outcome, instruction_revision_id`

const renamePreservingRefs = (database: DatabaseSync, from: string, to: string): void => {
  database.exec("PRAGMA legacy_alter_table = ON")
  try {
    database.exec(`ALTER TABLE ${from} RENAME TO ${to}`)
  } finally {
    database.exec("PRAGMA legacy_alter_table = OFF")
  }
}

const up = (database: DatabaseSync): void => {
  database.exec(`DROP TABLE IF EXISTS task_proposal_mutation_links;
    DROP TABLE IF EXISTS task_proposal_revisions;
    DROP TABLE IF EXISTS task_proposals;
    DELETE FROM data_backfills WHERE name = 'task_proposal_revisions_baseline';
    WITH RECURSIVE gone(rule_id) AS (
      SELECT rule_id FROM permission_rules
      WHERE subject_kind = 'tool' AND tool_name IN ('task_propose', 'space_inference_review')
      UNION
      SELECT rule.rule_id FROM permission_rules AS rule JOIN gone ON rule.from_rule_id = gone.rule_id
    )
    DELETE FROM permission_rules WHERE rule_id IN (SELECT rule_id FROM gone);
    DELETE FROM journal_records
      WHERE stream_id = 'automation:events'
        AND (event_type = 'task_proposal_changed'
          OR (event_type = 'entity_changed'
            AND json_valid(data_json)
            AND json_extract(data_json, '$.kind') = 'proposal'));`)

  renamePreservingRefs(database, "scheduled_tasks", "scheduled_tasks_prior")
  database.exec(SCHEDULED_TASKS_TABLE)
  database.exec(`INSERT INTO scheduled_tasks (${SCHEDULED_TASKS_COLUMNS})
    SELECT ${SCHEDULED_TASKS_COLUMNS}
    FROM scheduled_tasks_prior
    WHERE purpose <> 'space_review'`)
  database.exec("DROP TABLE scheduled_tasks_prior")
  for (const statement of SCHEDULED_TASKS_INDEXES) database.exec(statement)
  for (const statement of AUTOMATION_CONFIG_REVISIONS_TRIGGERS) database.exec(statement)

  renamePreservingRefs(database, "automation_runs", "automation_runs_prior")
  database.exec(AUTOMATION_RUNS_TABLE)
  database.exec(`INSERT INTO automation_runs (${AUTOMATION_RUNS_COLUMNS})
    SELECT ${AUTOMATION_RUNS_COLUMNS}
    FROM automation_runs_prior
    WHERE (purpose IS NULL OR purpose <> 'space_review')
      AND (outcome IS NULL OR outcome <> 'skipped:space_review_gate')`)
  database.exec("DROP TABLE automation_runs_prior")
  for (const statement of AUTOMATION_RUNS_INDEXES) database.exec(statement)
  database.exec(AUTOMATION_RUNS_IMMUTABLE_TRIGGER)

  renamePreservingRefs(database, "space_job_keys", "space_job_keys_prior")
  database.exec(TASK_JOB_KEYS_TABLE)
  database.exec(`INSERT INTO space_job_keys (automation_id, purpose, item_id)
    SELECT automation_id, purpose, item_id
    FROM space_job_keys_prior
    WHERE purpose = 'task_execution' AND item_id IS NOT NULL`)
  database.exec("DROP TABLE space_job_keys_prior")
}

export const retireTaskProposals: Migration = {
  version: 221,
  name: "retire_task_proposals",
  foreignKeys: {
    kind: "rebuilds",
    tables: ["scheduled_tasks", "automation_runs", "space_job_keys"]
  },
  up
}
