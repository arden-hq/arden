import type { Migration } from "./index.js"

export const SCRIPT_SEGMENTS_TABLE_SQL = `CREATE TABLE script_segments (
      script_ref TEXT NOT NULL CHECK(length(script_ref) BETWEEN 1 AND 512),
      segment INTEGER NOT NULL CHECK(segment >= 0),
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('active', 'rolled_over')),
      input_json TEXT CHECK(input_json IS NULL
        OR (json_valid(input_json) AND json_type(input_json) = 'object')),
      event_cursor INTEGER NOT NULL CHECK(event_cursor >= 0),
      created_at TEXT NOT NULL,
      rolled_at TEXT,
      PRIMARY KEY (script_ref, segment),
      CHECK((status = 'rolled_over') = (rolled_at IS NOT NULL))
    )`

export const SCRIPT_SEGMENTS_ACTIVE_INDEX_SQL = `CREATE UNIQUE INDEX idx_script_segments_active
      ON script_segments(script_ref) WHERE status = 'active'`

export const SCRIPT_SEGMENTS_SESSION_INDEX_SQL =
  "CREATE INDEX idx_script_segments_session ON script_segments(session_id)"

export const SCRIPT_CLOCK_READS_TABLE_SQL = `CREATE TABLE script_clock_reads (
      script_ref TEXT NOT NULL,
      segment INTEGER NOT NULL,
      seq INTEGER NOT NULL CHECK(seq >= 0),
      at_ms INTEGER NOT NULL CHECK(at_ms >= 0),
      PRIMARY KEY (script_ref, segment, seq),
      FOREIGN KEY (script_ref, segment) REFERENCES script_segments(script_ref, segment)
        ON DELETE CASCADE
    )`

export const SCRIPT_WAITS_TABLE_SQL = `CREATE TABLE script_waits (
      wait_id TEXT PRIMARY KEY CHECK(length(wait_id) BETWEEN 1 AND 600),
      script_ref TEXT NOT NULL,
      segment INTEGER NOT NULL,
      wait_seq INTEGER NOT NULL CHECK(wait_seq >= 0),
      kind TEXT NOT NULL CHECK(kind IN ('sleep', 'event')),
      wake_at_ms INTEGER CHECK(wake_at_ms IS NULL OR wake_at_ms >= 0),
      event_topic TEXT CHECK(event_topic IS NULL OR length(event_topic) BETWEEN 1 AND 200),
      event_filter_json TEXT CHECK(event_filter_json IS NULL
        OR (json_valid(event_filter_json) AND json_type(event_filter_json) = 'object')),
      status TEXT NOT NULL CHECK(status IN ('waiting', 'settled')),
      result_json TEXT CHECK(result_json IS NULL
        OR (json_valid(result_json) AND json_type(result_json) = 'object')),
      created_at TEXT NOT NULL,
      settled_at TEXT,
      UNIQUE (script_ref, segment, wait_seq),
      FOREIGN KEY (script_ref, segment) REFERENCES script_segments(script_ref, segment)
        ON DELETE CASCADE,
      CHECK(kind = 'event' OR (wake_at_ms IS NOT NULL AND event_topic IS NULL)),
      CHECK(kind = 'sleep' OR event_topic IS NOT NULL),
      CHECK((status = 'settled') = (result_json IS NOT NULL)),
      CHECK((status = 'settled') = (settled_at IS NOT NULL))
    )`

export const SCRIPT_WAITS_DUE_INDEX_SQL = `CREATE INDEX idx_script_waits_due
      ON script_waits(wake_at_ms) WHERE status = 'waiting' AND wake_at_ms IS NOT NULL`

export const SCRIPT_WAITS_TOPIC_INDEX_SQL = `CREATE INDEX idx_script_waits_topic
      ON script_waits(event_topic) WHERE status = 'waiting' AND kind = 'event'`

export const SCRIPT_EVENTS_TABLE_SQL = `CREATE TABLE script_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      topic TEXT NOT NULL CHECK(length(topic) BETWEEN 1 AND 200),
      payload_json TEXT NOT NULL CHECK(json_valid(payload_json)
        AND json_type(payload_json) = 'object'),
      created_at TEXT NOT NULL
    )`

export const SCRIPT_EVENTS_TOPIC_INDEX_SQL =
  "CREATE INDEX idx_script_events_topic ON script_events(topic, seq)"

export const SCRIPT_SESSION_KV_TABLE_SQL = `CREATE TABLE script_session_kv (
      session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
      key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 256),
      value_json TEXT NOT NULL CHECK(json_valid(value_json)),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, key)
    )`

export const AUTOMATION_EVENT_HANDLERS_TABLE_SQL = `CREATE TABLE automation_event_handlers (
      task_id TEXT PRIMARY KEY REFERENCES scheduled_tasks(task_id) ON DELETE CASCADE,
      code TEXT NOT NULL CHECK(length(code) BETWEEN 1 AND 20000),
      revision INTEGER NOT NULL CHECK(revision >= 1),
      updated_at TEXT NOT NULL
    )`

const statements = [
  SCRIPT_SEGMENTS_TABLE_SQL,
  SCRIPT_SEGMENTS_ACTIVE_INDEX_SQL,
  SCRIPT_SEGMENTS_SESSION_INDEX_SQL,
  SCRIPT_CLOCK_READS_TABLE_SQL,
  SCRIPT_WAITS_TABLE_SQL,
  SCRIPT_WAITS_DUE_INDEX_SQL,
  SCRIPT_WAITS_TOPIC_INDEX_SQL,
  SCRIPT_EVENTS_TABLE_SQL,
  SCRIPT_EVENTS_TOPIC_INDEX_SQL,
  SCRIPT_SESSION_KV_TABLE_SQL,
  AUTOMATION_EVENT_HANDLERS_TABLE_SQL
]

export const durableWaits: Migration = {
  version: 244,
  name: "durable_waits",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    for (const statement of statements) database.exec(statement)
  }
}
