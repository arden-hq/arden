import type { Migration } from "./index.js"

export const runModelUsageServedStop: Migration = {
  version: 220,
  name: "run_model_usage_served_stop",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec("ALTER TABLE run_model_usage ADD COLUMN served_model TEXT")
    database.exec("ALTER TABLE run_model_usage ADD COLUMN stop_reason TEXT")
  }
}
