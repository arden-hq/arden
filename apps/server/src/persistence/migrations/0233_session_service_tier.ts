import type { Migration } from "./index.js"

export const SESSIONS_SERVICE_TIER_COLUMN =
  "ALTER TABLE sessions ADD COLUMN service_tier TEXT CHECK(service_tier IS NULL OR service_tier IN ('standard', 'fast', 'ultrafast'))"

export const sessionServiceTier: Migration = {
  version: 233,
  name: "session_service_tier",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SESSIONS_SERVICE_TIER_COLUMN)
  }
}
