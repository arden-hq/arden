import type { OperationalSchemaSection } from "../section.js"
import { SPACE_TASK_REVISIONS_TRIGGERS } from "../../migrations/0222_proactive_prep.js"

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
    ...SPACE_TASK_REVISIONS_TRIGGERS,
    `CREATE TRIGGER space_task_events_state_version AFTER INSERT ON space_task_events
      BEGIN
        UPDATE space_task_events SET state_version = (SELECT MAX(version) FROM space_task_revisions WHERE item_id = NEW.item_id)
        WHERE event_id = NEW.event_id;
      END`,
    `CREATE TRIGGER space_task_revisions_immutable_update BEFORE UPDATE ON space_task_revisions
      BEGIN SELECT RAISE(ABORT, 'Work history versions are immutable'); END`
  ]
} as const satisfies OperationalSchemaSection
