import type { Migration } from "./index.js"

export const CONNECTION_ITEM_TAIL_COLUMN = `ALTER TABLE connection_item_threads
  ADD COLUMN item_tail TEXT GENERATED ALWAYS AS (substr(item_id, -10)) VIRTUAL`

export const CONNECTION_ITEM_TAIL_INDEX = `CREATE INDEX idx_connection_item_threads_tail
  ON connection_item_threads(item_tail)`

export const connectionItemTails: Migration = {
  version: 213,
  name: "connection_item_tails",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(CONNECTION_ITEM_TAIL_COLUMN)
    database.exec(CONNECTION_ITEM_TAIL_INDEX)
  }
}
