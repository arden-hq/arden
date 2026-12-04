import type { OperationalSchemaSection } from "../section.js"

export const workHistorySchemaSection = {
  name: "work-history",
  storageDomain: "work",
  tables: ["space_task_mutation_links", "space_task_revisions"],
  indexes: ["idx_space_task_mutation_links_call"],
  triggers: [
    "space_task_mutation_links_immutable",
    "space_task_revisions_insert",
    "space_task_revisions_update",
    "space_task_revisions_source_insert",
    "space_task_revisions_source_delete",
    "space_task_events_state_version",
    "space_task_revisions_immutable_update"
  ],
  statements: [
    `CREATE TABLE space_task_mutation_links (
      item_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      PRIMARY KEY (item_id, version),
      FOREIGN KEY (item_id, version) REFERENCES space_task_revisions(item_id, version) ON DELETE CASCADE,
      FOREIGN KEY (run_id, tool_call_id) REFERENCES tool_calls(run_id, tool_call_id) ON DELETE CASCADE
    )`,
    `CREATE INDEX idx_space_task_mutation_links_call ON space_task_mutation_links(run_id, tool_call_id)`,
    `CREATE TRIGGER space_task_mutation_links_immutable BEFORE UPDATE ON space_task_mutation_links BEGIN SELECT RAISE(ABORT, 'Mutation links are immutable'); END`,
    `CREATE TABLE space_task_revisions (
      item_id TEXT NOT NULL REFERENCES space_tasks(item_id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 1),
      kind TEXT NOT NULL CHECK(kind IN ('baseline', 'created', 'changed')),
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (item_id, version)
    )`,
    `CREATE TRIGGER space_task_revisions_insert AFTER INSERT ON space_tasks
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT NEW.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id), 0) + 1, 'created', json_object('space_id', NEW.space_id, 'home_session_id', NEW.home_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'status', NEW.status, 'owner', NEW.owner, 'runs_in', NEW.runs_in, 'token_budget', NEW.token_budget, 'blocked', NEW.blocked, 'waiting_on', NEW.waiting_on, 'due_at', NEW.due_at, 'next_attempt_at', NEW.next_attempt_at, 'completed_at', NEW.completed_at, 'created_by', NEW.created_by, 'capture', NEW.capture, 'continuation_context', NEW.continuation_context, 'origin_message_id', NEW.origin_message_id, 'original_body', NEW.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = NEW.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
    `CREATE TRIGGER space_task_revisions_update BEFORE UPDATE OF space_id, home_session_id, stable_key, text, body, status, owner, runs_in, token_budget, blocked, waiting_on, due_at, next_attempt_at, completed_at, created_by, capture, continuation_context, origin_message_id, original_body ON space_tasks
      WHEN NEW.space_id IS NOT OLD.space_id OR NEW.home_session_id IS NOT OLD.home_session_id OR NEW.stable_key IS NOT OLD.stable_key OR NEW.text IS NOT OLD.text OR NEW.body IS NOT OLD.body OR NEW.status IS NOT OLD.status OR NEW.owner IS NOT OLD.owner OR NEW.runs_in IS NOT OLD.runs_in OR NEW.token_budget IS NOT OLD.token_budget OR NEW.blocked IS NOT OLD.blocked OR NEW.waiting_on IS NOT OLD.waiting_on OR NEW.due_at IS NOT OLD.due_at OR NEW.next_attempt_at IS NOT OLD.next_attempt_at OR NEW.completed_at IS NOT OLD.completed_at OR NEW.created_by IS NOT OLD.created_by OR NEW.capture IS NOT OLD.capture OR NEW.continuation_context IS NOT OLD.continuation_context OR NEW.origin_message_id IS NOT OLD.origin_message_id OR NEW.original_body IS NOT OLD.original_body
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT OLD.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = OLD.item_id), 0) + 1, 'baseline', json_object('space_id', OLD.space_id, 'home_session_id', OLD.home_session_id, 'stable_key', OLD.stable_key, 'text', OLD.text, 'body', OLD.body, 'status', OLD.status, 'owner', OLD.owner, 'runs_in', OLD.runs_in, 'token_budget', OLD.token_budget, 'blocked', OLD.blocked, 'waiting_on', OLD.waiting_on, 'due_at', OLD.due_at, 'next_attempt_at', OLD.next_attempt_at, 'completed_at', OLD.completed_at, 'created_by', OLD.created_by, 'capture', OLD.capture, 'continuation_context', OLD.continuation_context, 'origin_message_id', OLD.origin_message_id, 'original_body', OLD.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = OLD.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = OLD.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT NEW.item_id, COALESCE((SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id), 0) + 1, 'changed', json_object('space_id', NEW.space_id, 'home_session_id', NEW.home_session_id, 'stable_key', NEW.stable_key, 'text', NEW.text, 'body', NEW.body, 'status', NEW.status, 'owner', NEW.owner, 'runs_in', NEW.runs_in, 'token_budget', NEW.token_budget, 'blocked', NEW.blocked, 'waiting_on', NEW.waiting_on, 'due_at', NEW.due_at, 'next_attempt_at', NEW.next_attempt_at, 'completed_at', NEW.completed_at, 'created_by', NEW.created_by, 'capture', NEW.capture, 'continuation_context', NEW.continuation_context, 'origin_message_id', NEW.origin_message_id, 'original_body', NEW.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = NEW.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ;
      END`,
    `CREATE TRIGGER space_task_revisions_source_insert AFTER INSERT ON space_task_sources
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id AND source_key <> NEW.source_key ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_tasks AS entity
        WHERE entity.item_id = NEW.item_id AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, (SELECT MAX(version) + 1 FROM space_task_revisions WHERE item_id = entity.item_id), 'changed', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM space_tasks AS entity WHERE entity.item_id = NEW.item_id;
      END`,
    `CREATE TRIGGER space_task_revisions_source_delete BEFORE DELETE ON space_task_sources
      BEGIN
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM space_tasks AS entity
        WHERE entity.item_id = OLD.item_id AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id);
        INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at)
        SELECT entity.item_id, (SELECT MAX(version) + 1 FROM space_task_revisions WHERE item_id = entity.item_id), 'changed', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id AND source_key <> OLD.source_key ORDER BY source_key)), '[]'))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM space_tasks AS entity WHERE entity.item_id = OLD.item_id;
      END`,
    `CREATE TRIGGER space_task_events_state_version AFTER INSERT ON space_task_events
      BEGIN
        UPDATE space_task_events SET state_version = (SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id)
        WHERE event_id = NEW.event_id;
      END`,
    `CREATE TRIGGER space_task_revisions_immutable_update BEFORE UPDATE ON space_task_revisions
      BEGIN SELECT RAISE(ABORT, 'Work history versions are immutable'); END`
  ]
} as const satisfies OperationalSchemaSection
