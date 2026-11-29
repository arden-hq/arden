import type { OperationalSchemaSection } from "../section.js"

export const operationsSchemaSection = {
  name: "operations",
  storageDomain: "operations",
  tables: ["owner_presence", "inbox_reads", "inbox_dismissals", "monitor_state"],
  indexes: ["idx_owner_presence_lease"],
  triggers: [],
  statements: [
    `CREATE TABLE owner_presence (
      client_id TEXT PRIMARY KEY,
      sequence INTEGER NOT NULL CHECK(sequence >= 0),
      last_seen_at TEXT,
      lease_until TEXT NOT NULL
    )`,
    "CREATE INDEX idx_owner_presence_lease ON owner_presence(lease_until)",
    `CREATE TABLE inbox_reads (
      item_key TEXT PRIMARY KEY,
      read_at TEXT NOT NULL
    )`,
    `CREATE TABLE inbox_dismissals (
      item_key TEXT PRIMARY KEY,
      dismissed_at TEXT NOT NULL
    )`,
    `CREATE TABLE monitor_state (
      namespace TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  ]
} as const satisfies OperationalSchemaSection
