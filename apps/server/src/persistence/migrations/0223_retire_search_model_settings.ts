import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const up = (database: DatabaseSync): void => {
  database.exec(`UPDATE monitor_state
    SET state = json_remove(state, '$.search')
    WHERE namespace = 'model_endpoint_settings'
      AND json_valid(state)`)
  database.exec("DELETE FROM monitor_state WHERE namespace = 'embedding_settings'")
}

export const retireSearchModelSettings: Migration = {
  version: 223,
  name: "retire_search_model_settings",
  foreignKeys: { kind: "enforced" },
  up
}
