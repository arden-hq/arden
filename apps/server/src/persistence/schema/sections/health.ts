import type { OperationalSchemaSection } from "../section.js"
import {
  HEALTH_DAILY_SUMMARIES_DAY_INDEX,
  HEALTH_DAILY_SUMMARIES_TABLE,
  HEALTH_SYNC_STATE_TABLE
} from "../../migrations/0226_health_daily_summaries.js"

export const healthSchemaSection = {
  name: "health",
  storageDomain: "operations",
  tables: ["health_daily_summaries", "health_sync_state"],
  indexes: ["health_daily_summaries_day"],
  triggers: [],
  statements: [
    HEALTH_DAILY_SUMMARIES_TABLE,
    HEALTH_DAILY_SUMMARIES_DAY_INDEX,
    HEALTH_SYNC_STATE_TABLE
  ]
} as const satisfies OperationalSchemaSection
