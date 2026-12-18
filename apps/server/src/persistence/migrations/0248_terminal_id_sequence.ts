import type { Migration } from "./index.js"

export const TERMINAL_ID_SEQUENCE_TABLE_SQL = `CREATE TABLE terminal_id_sequence (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      last_id INTEGER NOT NULL CHECK(last_id >= 0)
    )`

export const TERMINAL_ID_SEQUENCE_SEED_SQL =
  "INSERT INTO terminal_id_sequence(singleton, last_id) VALUES (1, 0)"

const restoreLastTerminalIdSql = `UPDATE terminal_id_sequence
      SET last_id = MAX(last_id,
        COALESCE((SELECT MAX(terminal_id) FROM terminal_notices), 0),
        COALESCE((SELECT CAST(MAX(json_extract(payload_json, '$.terminal_id')) AS INTEGER)
          FROM script_events WHERE topic = 'process.exited'
            AND json_type(payload_json, '$.terminal_id') IN ('integer', 'real')), 0))
      WHERE singleton = 1`

export const TERMINAL_ID_SEQUENCE_TRIGGER_SQL = `CREATE TRIGGER terminal_notices_id_sequence_ai
      AFTER INSERT ON terminal_notices BEGIN
        UPDATE terminal_id_sequence SET last_id = MAX(last_id, new.terminal_id) WHERE singleton = 1;
      END`

export const terminalIdSequence: Migration = {
  version: 248,
  name: "terminal_id_sequence",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(TERMINAL_ID_SEQUENCE_TABLE_SQL)
    database.exec(TERMINAL_ID_SEQUENCE_SEED_SQL)
    database.exec(restoreLastTerminalIdSql)
    database.exec(TERMINAL_ID_SEQUENCE_TRIGGER_SQL)
  }
}
