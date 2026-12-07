import type { OperationalSchemaSection } from "../section.js"
import {
  CONNECTION_ITEM_REF_COLUMN,
  CONNECTION_ITEM_REF_INDEX
} from "../../migrations/0213_connection_item_refs.js"
import { EVENT_THREADS_TABLE } from "../../migrations/0183_main_space.js"
import {
  CONNECTION_ITEMS_TABLE,
  CONNECTION_ITEMS_THREAD_INDEX
} from "../../migrations/0185_items_unrouted.js"
import {
  CONNECTION_CURSORS_CONSECUTIVE_FAILURES_COLUMN,
  CONNECTION_CURSORS_LAST_ERROR_COLUMN,
  CONNECTION_CURSORS_LAST_ERROR_KIND_COLUMN,
  CONNECTION_CURSORS_LAST_FETCHED_AT_COLUMN,
  CONNECTION_CURSORS_NEEDS_BASELINE_COLUMN,
  CONNECTION_CURSORS_NEXT_POLL_AT_COLUMN,
  SIGNAL_EVENT_SWITCHES_TABLE
} from "../../migrations/0225_signal_controls_and_health.js"

export const connectionItemsSchemaSection = {
  name: "connection-items",
  storageDomain: "work",
  tables: [
    "connection_items",
    "connection_cursors",
    "connection_item_threads",
    "event_threads",
    "signal_event_switches"
  ],
  indexes: [
    "idx_connection_items_thread",
    "idx_connection_item_threads_thread",
    "idx_connection_item_threads_ref"
  ],
  triggers: [],
  statements: [
    CONNECTION_ITEMS_TABLE,
    CONNECTION_ITEMS_THREAD_INDEX,
    `CREATE TABLE connection_cursors (
      source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
      account TEXT NOT NULL CHECK(length(account) > 0),
      cursor TEXT,
      poll_after TEXT,
      polled_at TEXT NOT NULL, since TEXT, watched_from TEXT,
      PRIMARY KEY (source, account)
    )`,
    `CREATE TABLE connection_item_threads (
      item_id TEXT PRIMARY KEY CHECK(length(item_id) > 0),
      source TEXT NOT NULL CHECK(length(source) BETWEEN 1 AND 64),
      account TEXT NOT NULL CHECK(length(account) > 0),
      thread_key TEXT NOT NULL CHECK(length(thread_key) > 0)
    )`,
    `CREATE INDEX idx_connection_item_threads_thread
      ON connection_item_threads(source, account, thread_key)`,
    CONNECTION_ITEM_REF_COLUMN,
    CONNECTION_ITEM_REF_INDEX,
    EVENT_THREADS_TABLE,
    CONNECTION_CURSORS_LAST_FETCHED_AT_COLUMN,
    CONNECTION_CURSORS_LAST_ERROR_COLUMN,
    CONNECTION_CURSORS_LAST_ERROR_KIND_COLUMN,
    CONNECTION_CURSORS_CONSECUTIVE_FAILURES_COLUMN,
    CONNECTION_CURSORS_NEXT_POLL_AT_COLUMN,
    CONNECTION_CURSORS_NEEDS_BASELINE_COLUMN,
    SIGNAL_EVENT_SWITCHES_TABLE
  ]
} as const satisfies OperationalSchemaSection
