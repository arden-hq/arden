import { connectionItemToken } from "../connections/item-ref.js"
import type { Migration } from "./index.js"

export const CONNECTION_ITEM_REF_COLUMN =
  "ALTER TABLE connection_item_threads ADD COLUMN item_ref TEXT"

export const CONNECTION_ITEM_REF_INDEX =
  "CREATE INDEX idx_connection_item_threads_ref ON connection_item_threads(item_ref)"

export const connectionItemRefs: Migration = {
  version: 213,
  name: "connection_item_refs",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.function("connection_item_token", { deterministic: true }, (itemId) =>
      connectionItemToken(String(itemId))
    )
    database.exec(CONNECTION_ITEM_REF_COLUMN)
    database.exec("UPDATE connection_item_threads SET item_ref = connection_item_token(item_id)")
    database.exec(CONNECTION_ITEM_REF_INDEX)
  }
}
