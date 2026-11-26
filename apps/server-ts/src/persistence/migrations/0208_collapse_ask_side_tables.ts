import type { DatabaseSync } from "node:sqlite"
import { AUTOMATION_PERMISSION_RULES_IDENTITY } from "./0204_automation_permission_rules.js"
import type { Migration } from "./index.js"

export const RUN_QUESTIONS_SIDE_COLUMNS: readonly [string, string] = [
  `ALTER TABLE run_questions ADD COLUMN permission_offer_json TEXT
      CHECK(permission_offer_json IS NULL OR (json_valid(permission_offer_json) AND json_type(permission_offer_json) = 'object'))`,
  `ALTER TABLE run_questions ADD COLUMN focus_choice_json TEXT
      CHECK(focus_choice_json IS NULL OR (json_valid(focus_choice_json) AND json_type(focus_choice_json) = 'object'))
      CHECK(permission_offer_json IS NULL OR focus_choice_json IS NULL)`
]

export const RUN_QUESTIONS_SIDE_INDEXES: readonly [string, string, string] = [
  `CREATE INDEX idx_run_questions_focus_space
      ON run_questions(json_extract(focus_choice_json, '$.space_id'), json_extract(focus_choice_json, '$.status'))
      WHERE focus_choice_json IS NOT NULL`,
  `CREATE INDEX idx_run_questions_focus_source
      ON run_questions(json_extract(focus_choice_json, '$.source_session_id'), json_extract(focus_choice_json, '$.status'))
      WHERE focus_choice_json IS NOT NULL`,
  `CREATE INDEX idx_run_questions_permission_offer_session
      ON run_questions(json_extract(permission_offer_json, '$.session_id'), created_at DESC)
      WHERE permission_offer_json IS NOT NULL`
]

export const ASK_PERMISSION_RULES_TABLE = `CREATE TABLE permission_rules (
      rule_id TEXT PRIMARY KEY CHECK(length(rule_id) > 0),
      list_kind TEXT NOT NULL CHECK(list_kind IN ('global', 'space', 'system', 'automation')),
      space_id TEXT REFERENCES spaces(space_id) ON DELETE CASCADE,
      automation_id TEXT REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
      subject_kind TEXT NOT NULL
        CHECK(subject_kind IN ('tool', 'connector', 'command', 'host_commands', 'words', 'path', 'vault_key')),
      tool_name TEXT CHECK(tool_name IS NULL OR length(tool_name) BETWEEN 1 AND 256),
      server_name TEXT REFERENCES mcp_servers(name) ON DELETE CASCADE,
      executable_path TEXT CHECK(executable_path IS NULL OR length(executable_path) > 0),
      argument_prefix_json TEXT CHECK(argument_prefix_json IS NULL OR
        (json_valid(argument_prefix_json) AND json_type(argument_prefix_json) = 'array')),
      words TEXT CHECK(words IS NULL OR length(words) BETWEEN 1 AND 2000),
      origin TEXT CHECK(origin IS NULL OR length(origin) BETWEEN 1 AND 512),
      path TEXT CHECK(path IS NULL OR (length(path) BETWEEN 1 AND 1000 AND substr(path, 1, 1) = '/')),
      access TEXT CHECK(access IS NULL OR access IN ('read', 'change')),
      key_name TEXT CHECK(key_name IS NULL OR length(key_name) BETWEEN 1 AND 64),
      key_id TEXT CHECK(key_id IS NULL OR length(key_id) BETWEEN 1 AND 64),
      decision TEXT NOT NULL CHECK(decision IN ('allow', 'ask', 'never')),
      source_kind TEXT NOT NULL CHECK(source_kind IN ('card', 'offer', 'settings', 'migrated')),
      source_run_id TEXT,
      source_tool_call_id TEXT,
      source_question_id TEXT REFERENCES run_questions(question_id) ON DELETE SET NULL,
      created_at TEXT,
      from_rule_id TEXT REFERENCES permission_rules(rule_id) ON DELETE CASCADE,
      CHECK((list_kind = 'space') = (space_id IS NOT NULL)),
      CHECK((list_kind = 'automation') = (automation_id IS NOT NULL)),
      CHECK((subject_kind = 'tool') = (tool_name IS NOT NULL)),
      CHECK(subject_kind != 'connector' OR server_name IS NOT NULL),
      CHECK(subject_kind IN ('tool', 'connector') OR server_name IS NULL),
      CHECK((subject_kind = 'command') = (executable_path IS NOT NULL)),
      CHECK((subject_kind = 'command') = (argument_prefix_json IS NOT NULL)),
      CHECK((subject_kind = 'words') = (words IS NOT NULL)),
      CHECK((subject_kind = 'path') = (path IS NOT NULL)),
      CHECK((subject_kind = 'path') = (access IS NOT NULL)),
      CHECK(subject_kind != 'path' OR decision != 'ask'),
      CHECK((subject_kind = 'vault_key') = (key_name IS NOT NULL)),
      CHECK((subject_kind = 'vault_key') = (key_id IS NOT NULL)),
      CHECK(origin IS NULL OR subject_kind = 'tool'),
      CHECK(subject_kind != 'host_commands' OR decision = 'ask'),
      CHECK((source_run_id IS NULL) = (source_tool_call_id IS NULL)),
      CHECK(source_kind = 'card' OR source_run_id IS NULL),
      CHECK(source_kind = 'offer' OR source_question_id IS NULL)
    )`

export const ASK_PERMISSION_RULES_TRIGGERS: readonly [string, string, string] = [
  `CREATE TRIGGER permission_rule_saved AFTER INSERT ON permission_rules BEGIN
      INSERT INTO permission_changes (
        permission_kind, permission_id, action, principal, subject_kind, server_name, tool_name,
        argument_count, next_mode, source_question_id, source_session_id, source_run_id,
        source_tool_call_id, occurred_at, recorded_at
      ) VALUES (
        'rule', NEW.rule_id, 'granted',
        CASE NEW.list_kind
          WHEN 'space' THEN 'space:' || NEW.space_id
          WHEN 'automation' THEN 'automation:' || NEW.automation_id
          ELSE NEW.list_kind END,
        NEW.subject_kind, NEW.server_name, NEW.tool_name,
        json_array_length(NEW.argument_prefix_json), NEW.decision, NEW.source_question_id,
        COALESCE((SELECT run.session_id FROM run_questions AS question
            JOIN chat_runs AS run ON run.run_id = question.run_id
            WHERE question.question_id = NEW.source_question_id),
          (SELECT session_id FROM chat_runs WHERE run_id = NEW.source_run_id)),
        NEW.source_run_id, NEW.source_tool_call_id, NEW.created_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END`,
  `CREATE TRIGGER permission_rule_changed AFTER UPDATE OF decision ON permission_rules
      WHEN OLD.decision IS NOT NEW.decision BEGIN
      INSERT INTO permission_changes (
        permission_kind, permission_id, action, principal, subject_kind, server_name, tool_name,
        argument_count, previous_mode, next_mode, source_question_id, source_session_id,
        source_run_id, source_tool_call_id, occurred_at, recorded_at
      ) VALUES (
        'rule', NEW.rule_id, 'changed',
        CASE NEW.list_kind
          WHEN 'space' THEN 'space:' || NEW.space_id
          WHEN 'automation' THEN 'automation:' || NEW.automation_id
          ELSE NEW.list_kind END,
        NEW.subject_kind, NEW.server_name, NEW.tool_name,
        json_array_length(NEW.argument_prefix_json), OLD.decision, NEW.decision,
        NEW.source_question_id,
        COALESCE((SELECT run.session_id FROM run_questions AS question
            JOIN chat_runs AS run ON run.run_id = question.run_id
            WHERE question.question_id = NEW.source_question_id),
          (SELECT session_id FROM chat_runs WHERE run_id = NEW.source_run_id)),
        NEW.source_run_id, NEW.source_tool_call_id, NEW.created_at,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END`,
  `CREATE TRIGGER permission_rule_removed BEFORE DELETE ON permission_rules BEGIN
      INSERT INTO permission_changes (
        permission_kind, permission_id, action, principal, subject_kind, server_name, tool_name,
        argument_count, previous_mode, source_question_id, source_session_id, source_run_id,
        source_tool_call_id, occurred_at, recorded_at
      ) VALUES (
        'rule', OLD.rule_id, 'revoked',
        CASE OLD.list_kind
          WHEN 'space' THEN 'space:' || OLD.space_id
          WHEN 'automation' THEN 'automation:' || OLD.automation_id
          ELSE OLD.list_kind END,
        OLD.subject_kind, OLD.server_name, OLD.tool_name,
        json_array_length(OLD.argument_prefix_json), OLD.decision, OLD.source_question_id,
        (SELECT source_session_id FROM permission_changes
          WHERE permission_kind = 'rule' AND permission_id = OLD.rule_id
          ORDER BY change_id LIMIT 1),
        OLD.source_run_id, OLD.source_tool_call_id,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      );
    END`
]

const up = (database: DatabaseSync): void => {
  for (const statement of RUN_QUESTIONS_SIDE_COLUMNS) database.exec(statement)

  database.exec(`UPDATE run_questions
    SET permission_offer_json = (
      SELECT json_object(
        'session_id', offer.session_id,
        'tool_name', offer.tool_name,
        'server_name', offer.server_name,
        'change', json(offer.change_json),
        'source_kind', offer.source_kind,
        'source_message_id', offer.source_message_id,
        'choices', json(offer.choices_json),
        'decision', offer.decision,
        'settled_at', offer.settled_at
      )
      FROM permission_offers AS offer
      WHERE offer.question_id = run_questions.question_id
    )
    WHERE EXISTS (
      SELECT 1 FROM permission_offers AS offer
      WHERE offer.question_id = run_questions.question_id
    )`)

  database.exec(`UPDATE run_questions
    SET focus_choice_json = (
      SELECT json_object(
        'choice_id', choice.choice_id,
        'source_session_id', choice.source_session_id,
        'space_id', choice.space_id,
        'revision', choice.revision,
        'target', json(choice.target_json),
        'capture_policy', json(choice.capture_policy_json),
        'status', choice.status,
        'decision', choice.decision,
        'result_session_id', choice.result_session_id,
        'target_session_id', choice.target_session_id,
        'settlement_client_id', choice.settlement_client_id,
        'transition', choice.transition,
        'transitioned_at', choice.transitioned_at,
        'created_at', choice.created_at,
        'updated_at', choice.updated_at,
        'settled_at', choice.settled_at
      )
      FROM focus_choices AS choice
      WHERE choice.question_id = run_questions.question_id
    )
    WHERE EXISTS (
      SELECT 1 FROM focus_choices AS choice
      WHERE choice.question_id = run_questions.question_id
    )`)

  database.exec("PRAGMA legacy_alter_table = ON")
  try {
    database.exec("ALTER TABLE permission_rules RENAME TO permission_rules_prior")
  } finally {
    database.exec("PRAGMA legacy_alter_table = OFF")
  }

  database.exec(ASK_PERMISSION_RULES_TABLE)
  database.exec(`INSERT INTO permission_rules (
      rule_id, list_kind, space_id, automation_id, subject_kind, tool_name, server_name,
      executable_path, argument_prefix_json, words, origin, path, access, key_name, key_id,
      decision, source_kind, source_run_id, source_tool_call_id, source_question_id,
      created_at, from_rule_id
    )
    SELECT rule_id, list_kind, space_id, automation_id, subject_kind, tool_name, server_name,
      executable_path, argument_prefix_json, words, origin, path, access, key_name, key_id,
      decision, source_kind, source_run_id, source_tool_call_id,
      CASE WHEN source_question_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM run_questions WHERE question_id = permission_rules_prior.source_question_id)
        THEN source_question_id ELSE NULL END,
      created_at, from_rule_id
    FROM permission_rules_prior`)
  database.exec("DROP TABLE permission_rules_prior")
  database.exec(AUTOMATION_PERMISSION_RULES_IDENTITY)
  database.exec("CREATE INDEX idx_permission_rules_from_rule_id ON permission_rules(from_rule_id)")
  database.exec("CREATE INDEX idx_permission_rules_server_name ON permission_rules(server_name)")
  database.exec(
    "CREATE INDEX idx_permission_rules_source_question_id ON permission_rules(source_question_id)"
  )
  database.exec("CREATE INDEX idx_permission_rules_space_id ON permission_rules(space_id)")
  database.exec(
    "CREATE INDEX idx_permission_rules_automation_id ON permission_rules(automation_id)"
  )
  for (const trigger of ASK_PERMISSION_RULES_TRIGGERS) database.exec(trigger)

  database.exec("DROP TABLE permission_offers")
  database.exec("DROP TABLE focus_choices")
  for (const index of RUN_QUESTIONS_SIDE_INDEXES) database.exec(index)
}

export const collapseAskSideTables: Migration = {
  version: 208,
  name: "collapse_ask_side_tables",
  foreignKeys: { kind: "rebuilds", tables: ["permission_rules"] },
  up
}
