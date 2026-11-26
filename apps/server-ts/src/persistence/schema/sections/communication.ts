import type { OperationalSchemaSection } from "../section.js"
import {
  DELIVERY_MESSAGE_ID_COLUMN,
  DELIVERY_MESSAGE_INDEX
} from "../../migrations/0186_delivery_message_id.js"

export const communicationSequenceColumnSql = `ALTER TABLE automation_deliveries ADD COLUMN
      communication_sequence INTEGER CHECK(
        communication_sequence IS NULL OR communication_sequence > 0
      )`

export const communicationSchemaSection = {
  name: "communication",
  storageDomain: "work",
  tables: ["communication_sequence_clock", "space_continuity_seen", "run_endings", "entity_events"],
  indexes: [
    "idx_automation_deliveries_communication_sequence",
    "idx_automation_deliveries_communication_space",
    "idx_run_endings_undecided",
    "idx_automation_deliveries_answer",
    "idx_automation_deliveries_message",
    "idx_run_endings_status_at"
  ],
  triggers: [],
  statements: [
    communicationSequenceColumnSql,
    DELIVERY_MESSAGE_ID_COLUMN,
    DELIVERY_MESSAGE_INDEX,
    `CREATE UNIQUE INDEX idx_automation_deliveries_communication_sequence
      ON automation_deliveries(communication_sequence)
      WHERE communication_sequence IS NOT NULL`,
    `CREATE INDEX idx_automation_deliveries_communication_space
      ON automation_deliveries(
        json_extract(payload, '$.destinationSpaceId'), communication_sequence
      )
      WHERE json_extract(payload, '$.kind') = 'communication'`,
    `CREATE TABLE communication_sequence_clock (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      current_sequence INTEGER NOT NULL CHECK(current_sequence >= 0)
    )`,
    "INSERT INTO communication_sequence_clock(singleton_id, current_sequence) VALUES(1, 0)",
    `CREATE TABLE space_continuity_seen (
      space_id TEXT PRIMARY KEY REFERENCES spaces(space_id) ON DELETE CASCADE,
      state_version INTEGER NOT NULL DEFAULT 0 CHECK(state_version >= 0),
      arrivals_through INTEGER NOT NULL DEFAULT 0 CHECK(arrivals_through >= 0),
      task_events_through INTEGER NOT NULL DEFAULT 0 CHECK(task_events_through >= 0),
      question_changes_through INTEGER NOT NULL DEFAULT 0 CHECK(question_changes_through >= 0),
      last_acknowledgement_hash TEXT CHECK(
        last_acknowledgement_hash IS NULL OR (
          length(last_acknowledgement_hash) = 64 AND
          last_acknowledgement_hash NOT GLOB '*[^0-9a-f]*'
        )
      ),
      acknowledged_at TEXT
    )`,
    `CREATE TABLE run_endings (
      run_id TEXT PRIMARY KEY REFERENCES chat_runs(run_id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK(purpose IN ('chat', 'user_automation', 'system', 'task_execution')),
      status TEXT NOT NULL CHECK(status IN ('finished', 'blocked', 'failed', 'cancelled', 'silent', 'waiting')),
      detail TEXT,
      text TEXT NOT NULL,
      place TEXT,
      place_kind TEXT NOT NULL CHECK(place_kind IN ('own', 'chat', 'parent', 'sender', 'gone')),
      occurred_at TEXT NOT NULL,
      shown INTEGER NOT NULL CHECK(shown IN (0, 1)),
      decided INTEGER NOT NULL CHECK(decided IN (0, 1)),
      delivery_error TEXT
    )`,
    `CREATE TABLE entity_events (
      key TEXT PRIMARY KEY CHECK(length(key) BETWEEN 1 AND 256),
      entity TEXT NOT NULL CHECK(entity IN ('task', 'automation')),
      entity_id TEXT NOT NULL,
      event TEXT NOT NULL CHECK(event IN ('done', 'paused', 'failed', 'posted')),
      text TEXT NOT NULL,
      place TEXT,
      place_kind TEXT NOT NULL CHECK(place_kind IN ('own', 'chat', 'gone')),
      occurred_at TEXT NOT NULL,
      shown INTEGER NOT NULL CHECK(shown IN (0, 1)),
      delivery_error TEXT
    )`,
    `CREATE INDEX idx_run_endings_undecided ON run_endings(run_id) WHERE decided = 0`,
    `CREATE INDEX idx_automation_deliveries_answer
      ON automation_deliveries(destinations) WHERE json_extract(payload, '$.kind') = 'answer'`,
    `CREATE INDEX idx_run_endings_status_at
      ON run_endings(status, decided, julianday(occurred_at))`
  ]
} as const satisfies OperationalSchemaSection
