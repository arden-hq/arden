import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

export const SPACE_PROACTIVITY_COLUMN =
  "ALTER TABLE spaces ADD COLUMN proactivity TEXT NOT NULL DEFAULT 'prepare' CHECK(proactivity IN ('notify', 'prepare', 'act'))"

export const TASK_WORK_MODE_COLUMN =
  "ALTER TABLE space_tasks ADD COLUMN work_mode TEXT NOT NULL DEFAULT 'full' CHECK(work_mode IN ('full', 'prep'))"

export const SPACE_REVOKE_TASK_ATTEMPTS_TRIGGER = `CREATE TRIGGER space_revoke_task_attempts AFTER UPDATE OF archived_at ON spaces
      WHEN NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL
      BEGIN
        UPDATE spaces SET policy_generation = policy_generation + 1 WHERE space_id = NEW.space_id;
        UPDATE space_tasks SET generation = generation + 1 WHERE space_id = NEW.space_id;
        UPDATE automation_deliveries SET status = 'discarded',
          payload = json_set(payload, '$.withdrawal', json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'reason', 'space_policy_changed'))
          WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'answer'
            AND json_extract(payload, '$.context.task.item_id') IN
              (SELECT item_id FROM space_tasks WHERE space_id = NEW.space_id);
      END`

export const SPACE_REVISIONS_TRIGGERS = [
  `CREATE TRIGGER space_revisions_insert AFTER INSERT ON spaces WHEN 1
      BEGIN
        INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at) SELECT NEW.space_id, COALESCE((SELECT MAX(version) FROM space_revisions WHERE space_id = NEW.space_id), 0) + 1, 'created', json_object('name', NEW.name, 'instructions', NEW.instructions, 'instructions_source', NEW.instructions_source, 'page_path', NEW.page_path, 'page_id', NEW.page_id, 'inference_policy', NEW.inference_policy, 'proactivity', NEW.proactivity, 'archived_at', NEW.archived_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`,
  `CREATE TRIGGER space_revisions_update BEFORE UPDATE OF name, instructions, instructions_source, page_path, page_id, inference_policy, proactivity, archived_at ON spaces
      WHEN (1) AND json_object('name', OLD.name, 'instructions', OLD.instructions, 'instructions_source', OLD.instructions_source, 'page_path', OLD.page_path, 'page_id', OLD.page_id, 'inference_policy', OLD.inference_policy, 'proactivity', OLD.proactivity, 'archived_at', OLD.archived_at) IS NOT json_object('name', NEW.name, 'instructions', NEW.instructions, 'instructions_source', NEW.instructions_source, 'page_path', NEW.page_path, 'page_id', NEW.page_id, 'inference_policy', NEW.inference_policy, 'proactivity', NEW.proactivity, 'archived_at', NEW.archived_at)
      BEGIN
        INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at) SELECT OLD.space_id, COALESCE((SELECT MAX(version) FROM space_revisions WHERE space_id = OLD.space_id), 0) + 1, 'baseline', json_object('name', OLD.name, 'instructions', OLD.instructions, 'instructions_source', OLD.instructions_source, 'page_path', OLD.page_path, 'page_id', OLD.page_id, 'inference_policy', OLD.inference_policy, 'proactivity', OLD.proactivity, 'archived_at', OLD.archived_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM space_revisions WHERE space_id = OLD.space_id);
        INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at) SELECT NEW.space_id, COALESCE((SELECT MAX(version) FROM space_revisions WHERE space_id = NEW.space_id), 0) + 1, 'changed', json_object('name', NEW.name, 'instructions', NEW.instructions, 'instructions_source', NEW.instructions_source, 'page_path', NEW.page_path, 'page_id', NEW.page_id, 'inference_policy', NEW.inference_policy, 'proactivity', NEW.proactivity, 'archived_at', NEW.archived_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE 1;
      END`
] as const

export const SPACE_TASK_REVISIONS_TRIGGERS = [
  `CREATE TRIGGER space_task_revisions_insert AFTER INSERT ON space_tasks
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT NEW.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id), 0) + 1, 'created', json_object('space_id', NEW.space_id, 'home_session_id', NEW.home_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'status', NEW.status, 'owner', NEW.owner, 'runs_in', NEW.runs_in, 'work_mode', NEW.work_mode, 'token_budget', NEW.token_budget, 'blocked', NEW.blocked, 'waiting_on', NEW.waiting_on, 'due_at', NEW.due_at, 'next_attempt_at', NEW.next_attempt_at, 'completed_at', NEW.completed_at, 'created_by', NEW.created_by, 'capture', NEW.capture, 'continuation_context', NEW.continuation_context, 'origin_message_id', NEW.origin_message_id, 'original_body', NEW.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = NEW.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
  `CREATE TRIGGER space_task_revisions_update BEFORE UPDATE OF space_id, home_session_id, stable_key, text, body, status, owner, runs_in, work_mode, token_budget, blocked, waiting_on, due_at, next_attempt_at, completed_at, created_by, capture, continuation_context, origin_message_id, original_body ON space_tasks
      WHEN NEW.space_id IS NOT OLD.space_id OR NEW.home_session_id IS NOT OLD.home_session_id OR NEW.stable_key IS NOT OLD.stable_key OR NEW.text IS NOT OLD.text OR NEW.body IS NOT OLD.body OR NEW.status IS NOT OLD.status OR NEW.owner IS NOT OLD.owner OR NEW.runs_in IS NOT OLD.runs_in OR NEW.work_mode IS NOT OLD.work_mode OR NEW.token_budget IS NOT OLD.token_budget OR NEW.blocked IS NOT OLD.blocked OR NEW.waiting_on IS NOT OLD.waiting_on OR NEW.due_at IS NOT OLD.due_at OR NEW.next_attempt_at IS NOT OLD.next_attempt_at OR NEW.completed_at IS NOT OLD.completed_at OR NEW.created_by IS NOT OLD.created_by OR NEW.capture IS NOT OLD.capture OR NEW.continuation_context IS NOT OLD.continuation_context OR NEW.origin_message_id IS NOT OLD.origin_message_id OR NEW.original_body IS NOT OLD.original_body
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT OLD.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = OLD.item_id), 0) + 1, 'baseline', json_object('space_id', OLD.space_id, 'home_session_id', OLD.home_session_id, 'stable_key', OLD.stable_key, 'text', OLD.text, 'body', OLD.body, 'status', OLD.status, 'owner', OLD.owner, 'runs_in', OLD.runs_in, 'work_mode', OLD.work_mode, 'token_budget', OLD.token_budget, 'blocked', OLD.blocked, 'waiting_on', OLD.waiting_on, 'due_at', OLD.due_at, 'next_attempt_at', OLD.next_attempt_at, 'completed_at', OLD.completed_at, 'created_by', OLD.created_by, 'capture', OLD.capture, 'continuation_context', OLD.continuation_context, 'origin_message_id', OLD.origin_message_id, 'original_body', OLD.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = OLD.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = OLD.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT NEW.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id), 0) + 1, 'changed', json_object('space_id', NEW.space_id, 'home_session_id', NEW.home_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'status', NEW.status, 'owner', NEW.owner, 'runs_in', NEW.runs_in, 'work_mode', NEW.work_mode, 'token_budget', NEW.token_budget, 'blocked', NEW.blocked, 'waiting_on', NEW.waiting_on, 'due_at', NEW.due_at, 'next_attempt_at', NEW.next_attempt_at, 'completed_at', NEW.completed_at, 'created_by', NEW.created_by, 'capture', NEW.capture, 'continuation_context', NEW.continuation_context, 'origin_message_id', NEW.origin_message_id, 'original_body', NEW.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = NEW.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
  `CREATE TRIGGER space_task_revisions_source_insert AFTER INSERT ON space_task_sources
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'work_mode', entity.work_mode, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id AND source_key <> NEW.source_key ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_tasks AS entity
        WHERE entity.item_id = NEW.item_id AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, (SELECT MAX(version) + 1 FROM space_task_revisions WHERE item_id = entity.item_id), 'changed', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'work_mode', entity.work_mode, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM space_tasks AS entity WHERE entity.item_id = NEW.item_id;
      END`,
  `CREATE TRIGGER space_task_revisions_source_delete BEFORE DELETE ON space_task_sources
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'work_mode', entity.work_mode, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_tasks AS entity
        WHERE entity.item_id = OLD.item_id AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, (SELECT MAX(version) + 1 FROM space_task_revisions WHERE item_id = entity.item_id), 'changed', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'work_mode', entity.work_mode, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id AND source_key <> OLD.source_key ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM space_tasks AS entity WHERE entity.item_id = OLD.item_id;
      END`
] as const

const up = (database: DatabaseSync): void => {
  database.exec("DROP TRIGGER IF EXISTS space_revoke_task_attempts")
  database.exec("DROP TRIGGER IF EXISTS space_revisions_insert")
  database.exec("DROP TRIGGER IF EXISTS space_revisions_update")
  database.exec("DROP TRIGGER IF EXISTS space_task_revisions_insert")
  database.exec("DROP TRIGGER IF EXISTS space_task_revisions_update")
  database.exec("DROP TRIGGER IF EXISTS space_task_revisions_source_insert")
  database.exec("DROP TRIGGER IF EXISTS space_task_revisions_source_delete")

  database.exec(SPACE_PROACTIVITY_COLUMN)
  database.exec(`UPDATE spaces SET proactivity = CASE
    WHEN json_extract(inference_policy, '$.enabled') = 0 THEN 'notify'
    ELSE 'prepare'
  END`)
  database.exec(TASK_WORK_MODE_COLUMN)

  database.exec(SPACE_REVOKE_TASK_ATTEMPTS_TRIGGER)
  for (const trigger of SPACE_REVISIONS_TRIGGERS) database.exec(trigger)
  for (const trigger of SPACE_TASK_REVISIONS_TRIGGERS) database.exec(trigger)
}

export const proactivePrep: Migration = {
  version: 222,
  name: "proactive_prep",
  foreignKeys: { kind: "enforced" },
  up
}
