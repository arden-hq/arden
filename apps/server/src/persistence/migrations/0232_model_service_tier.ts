import { Option, Schema } from "effect"
import type { Migration } from "./index.js"

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

export const CHAT_RUNS_SERVICE_TIER_COLUMN =
  "ALTER TABLE chat_runs ADD COLUMN service_tier TEXT CHECK(service_tier IS NULL OR service_tier IN ('fast', 'ultrafast'))"

export const modelServiceTier: Migration = {
  version: 232,
  name: "model_service_tier",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(CHAT_RUNS_SERVICE_TIER_COLUMN)
    const row = database.prepare("SELECT settings_json AS text FROM model_settings").get()
    if (row === undefined || row.text === null) return
    const decoded = Schema.decodeUnknownOption(JsonObject)(String(row.text))
    if (Option.isNone(decoded)) return
    const settings = decoded.value
    const overrides = settings["roleOverrides"]
    const nextOverrides: Record<string, unknown> = {}
    if (typeof overrides === "object" && overrides !== null && !Array.isArray(overrides)) {
      for (const [role, entry] of Object.entries(overrides)) {
        if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
          nextOverrides[role] = "serviceTier" in entry ? entry : { ...entry, serviceTier: null }
        } else {
          nextOverrides[role] = entry
        }
      }
    }
    const modelServiceTiers = "modelServiceTiers" in settings ? settings["modelServiceTiers"] : {}
    database.prepare("UPDATE model_settings SET settings_json = ?").run(
      JSON.stringify({
        ...settings,
        modelServiceTiers,
        ...(typeof overrides === "object" && overrides !== null && !Array.isArray(overrides)
          ? { roleOverrides: nextOverrides }
          : {})
      })
    )
  }
}
